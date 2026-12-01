#!/usr/bin/env bash
set -euo pipefail

if [[ ${RUNNER_ENVIRONMENT:-} != github-hosted ]]; then
  echo 'Run this script on a disposable GitHub-hosted runner.' >&2
  exit 1
fi

archive=${1:?Pass the Meep release archive}
test -s "$archive"

if [[ ! -x /usr/sbin/sshd ]]; then
  sudo apt-get update -qq
  sudo apt-get install -y --no-install-recommends openssh-server
fi

sudo useradd --system --create-home --home-dir /var/lib/meep --shell /bin/bash meep
sudo install -d -m 0750 -o meep -g meep /srv/meep /srv/meep/releases /srv/meep/shared /srv/meep/shared/data
sed 's|^DATABASE_PATH=.*|DATABASE_PATH=/srv/meep/shared/data/mianji.sqlite|' .env.example |
  sudo install -m 0600 -o meep -g meep /dev/stdin /srv/meep/shared/.env
sudo install -m 0755 deploy/release.sh /usr/local/bin/meep-deploy
sudo install -m 0644 deploy/meep.service /etc/systemd/system/meep.service
sudo install -d /etc/systemd/system/meep.service.d
printf '[Service]\nEnvironment="PATH=%s:/usr/local/bin:/usr/bin:/bin"\n' "$(dirname "$(command -v node)")" |
  sudo tee /etc/systemd/system/meep.service.d/node.conf >/dev/null
printf '%s\n' 'meep ALL=(root) NOPASSWD: /usr/bin/systemctl restart meep.service, /usr/bin/systemctl stop meep.service' |
  sudo install -m 0440 /dev/stdin /etc/sudoers.d/meep
sudo systemctl daemon-reload

ssh_dir=$(mktemp -d)
ssh_port=2222
ssh-keygen -q -t ed25519 -N '' -f "$ssh_dir/client"
ssh-keygen -q -t ed25519 -N '' -f "$ssh_dir/host"
sudo install -d -m 0700 -o meep -g meep /var/lib/meep/.ssh
printf 'restrict,command="/usr/local/bin/meep-deploy /srv/meep" %s\n' "$(cat "$ssh_dir/client.pub")" |
  sudo install -m 0600 -o meep -g meep /dev/stdin /var/lib/meep/.ssh/authorized_keys
printf '[127.0.0.1]:%s %s\n' "$ssh_port" "$(cat "$ssh_dir/host.pub")" > "$ssh_dir/known_hosts"

cat > "$ssh_dir/sshd_config" <<EOF
ListenAddress 127.0.0.1
Port $ssh_port
HostKey $ssh_dir/host
PidFile $ssh_dir/sshd.pid
UsePAM yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers meep
EOF

sudo install -d -m 0755 /run/sshd
sudo /usr/sbin/sshd -f "$ssh_dir/sshd_config" -E "$ssh_dir/sshd.log"
if ! ssh -T -p "$ssh_port" -l meep -i "$ssh_dir/client" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o ConnectTimeout=15 -o UserKnownHostsFile="$ssh_dir/known_hosts" \
  -- 127.0.0.1 < "$archive"; then
  sudo cat "$ssh_dir/sshd.log"
  sudo journalctl -u meep.service -n 50 --no-pager
  exit 1
fi

curl --fail --silent --show-error --max-time 5 --output /dev/null http://127.0.0.1:4173/
curl --fail --silent --show-error --max-time 5 --output /dev/null http://127.0.0.1:4173/api/session
echo 'Meep home page and session API returned HTTP success.'
