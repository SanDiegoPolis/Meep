# 面基地图（Meep）

面向社区成员的城市级世界地图。成员可以设置老家、常驻地和外出时段，查看其他成员公开的城市与可约状态。

- 用户名注册的新账号默认「随时可约」，初始昵称取注册时的用户名。成员可以单独设置头像和资料的公开范围，QQ 号和微信号默认不公开。
- 个人资料支持上传 5 MB 以内的 JPG、PNG 或 WebP 头像。配置 QQ 授权后，成员也可以授权同步 QQ 头像。
- 「外出计划」页面可单独管理外出城市和日期。可按所选风格预览文案，需要时点击「复制文案」。
- 管理员可以设置全站可填写的资料项，以及登录城市与计划不一致时的临时地点有效期。

## 本地运行

需要 Node.js 24 或更新版本。项目使用 Node.js 自带的 HTTP 和 SQLite 模块，无需安装 npm 依赖。

```sh
npm run demo
```

打开 [本机演示站](http://127.0.0.1:4173/)，点「体验成员」或「体验管理员」。演示使用虚构资料和内存数据库，重启后恢复初始数据。登录时会模拟一次城市不符，可体验保留原地点或临时更新。端口被占用时，可设置 `DEMO_PORT` 再启动。

用 `npm start` 启动本机站点后，可以注册用户名和密码。账号和资料保存在 SQLite，重启后仍可登录。

## 正式部署

Linux 服务器可以通过 GitHub Actions 自动测试并发布。首次配置见 [CI/CD 部署指南](deploy/README.md)。

### GPT Sites

将 `.openai/hosting.example.json` 复制为 `.openai/hosting.json` 并填写自己的站点 ID。安装开发依赖后运行 `npm run build:sites`，生成 `dist/server/index.js`。发布包需包含 `.openai/hosting.json` 和 `drizzle/` 里的数据库迁移。GPT Sites 通过 `DB` 绑定提供独立的 D1 数据库，用户名注册、资料、头像与外出计划随站点版本更新保留。

GPT Sites 版启用用户名和密码登录。注册后，管理员可从个人资料页复制账号标识，在站点环境变量中设置 `ADMIN_ACCOUNTS` 并部署该配置。

### 用户名和密码

用户在地图页点击「注册」，设置 2–16 个字符的用户名及至少 8 个字符的密码。用户名可以全用汉字，也可混用英文字母、数字和下划线。注册时可实时查看密码强度。注册成功后自动登录，进入个人资料页，逐项高亮可填写的字段，可随时跳过引导。以后可以直接用同一用户名和密码登录。登录时用户名不区分大小写，个人资料中的昵称可单独设置。

忘记密码时，由管理员核实账号归属后重置。命令会生成随机密码，并注销该账号的现有会话。

```sh
node --env-file-if-exists=.env server/member.js reset --username member_name
```

### 恢复其他登录方式

邮箱、手机号、QQ 和 MUA 登录及其账号绑定默认暂停，登录和注册页将这些入口标为「正在开发中」。既有账号和绑定保留。需要恢复时，在 `.env` 中设置 `ENABLE_LEGACY_LOGIN=1` 并重启服务。已有账号的成员可从「其他登录方式」继续登录原账号。

#### 配置 QQ 登录

1. 在 QQ 互联创建网站应用，开通 `get_user_info` 接口。登记完整的 HTTPS 回调地址，例如 `https://map.example.com/auth/qq/callback`。 [QQ 互联管理中心](https://connect.qq.com/manage.html#/) · [回调地址说明](https://wiki.connect.qq.com/回调地址常见问题及修改方法/)
2. 将 [`.env.example`](.env.example) 复制为 `.env`，把示例域名和应用凭据换成实际值。

   ```dotenv
   APP_ORIGIN=https://map.example.com
   QQ_CLIENT_ID=你的AppID
   QQ_CLIENT_SECRET=你的AppKey
   ```

3. 配置 HTTPS 反向代理，将网站请求转发到 Node.js，默认地址为 `127.0.0.1:4173`。在项目目录运行 `npm start`，然后打开公网域名测试 QQ 登录。

`APP_ORIGIN` 填网站的源地址，程序会自动拼接 `/auth/qq/callback`。应用密钥保存在服务器的 `.env` 中。

### 数据和管理员

数据库默认位于 `data/mianji.sqlite`，可用 `DATABASE_PATH` 指定持久化路径。备份可使用 SQLite 在线备份，或停止服务后备份整个数据目录。

首次登录后，从个人资料页底部复制账号标识，填入 `ADMIN_ACCOUNTS` 并重启。多个账号标识用英文逗号分隔。

### 邮箱和手机号登录

恢复后，邮箱登录和手机号登录各有独立入口，与 QQ、MUA 并列。成员首次通过验证码验证时自动注册，后续验证会登录同一账号。手机号支持中国大陆 11 位号码和带国家区号的国际格式。

运行 `npm run auth:preview`，打开 [本机登录预览](http://127.0.0.1:4180/)。验证码在页面上显示，QQ 和 MUA 使用本地模拟授权。账号保存在独立的内存数据库中，预览服务重启后清空。可用 `AUTH_PREVIEW_PORT` 更改预览端口。

登录后，可在「个人资料 → 账号绑定」验证其他登录方式。绑定成功后，退出再用绑定的方式进入，会保留原账号资料。每种方式可绑定一个凭据。凭据已用于另一个账号时会提示冲突。

本机验收真实投递时，将需要测试的发送配置放进 `.env.auth-test`，运行 `npm run auth:live-test`，打开 [本机投递实测](http://127.0.0.1:4180/)。若该端口正在运行旧登录预览，先停止旧预览。两个渠道可单独启用，页面提示验证码发送结果，从真实收件箱或短信读取验证码后提交。此模式仅监听本机，使用独立的内存数据库。用 `onboarding@resend.dev` 发件时，收件人需填写自己的 Resend 注册邮箱。 [Resend 测试发件说明](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)

公网发码按渠道在 `.env` 中配置，配置后重启服务。

- 邮箱使用 `RESEND_API_KEY` 和 `EMAIL_FROM`，发件地址使用已在 Resend 验证的域名。 [Resend 发信文档](https://resend.com/docs/api-reference/emails/send-email)
- 短信使用 `TENCENT_SMS_SECRET_ID`、`TENCENT_SMS_SECRET_KEY`、`TENCENT_SMS_APP_ID`、`TENCENT_SMS_SIGN_NAME` 和 `TENCENT_SMS_TEMPLATE_ID`。填入通过审核的签名内容及只含一个验证码变量的模板。发送国际或港澳台短信需要对应地区的模板。 [腾讯云短信文档](https://cloud.tencent.com/document/product/382/55981)

管理员仍可手动开通密码账号。同一次开通绑定邮箱和手机号时，两项都能登录同一个账号。

```sh
node --env-file=.env server/member.js add --email member@example.com --phone +8613800138000
```

命令会生成随机密码。管理员核实联系方式后，将密码私下交给成员。需要重置时，用 `reset --email member@example.com` 或 `reset --phone +8613800138000`，成员的现有会话随即失效。

使用 systemd 部署时，以服务运行账号执行命令，将 `--env-file` 指向服务用的 `shared/.env`，从当前发布目录运行 `server/member.js`。公网登录使用 `APP_ORIGIN` 指定的 HTTPS 地址。反向代理需按连接实际协议覆盖 `X-Forwarded-Proto`，应用端口仅供反向代理访问。

## 可选配置

### MUA 登录

MUA Union OAuth 是为项目作者的个人使用场景保留的可选登录方式。使用用户名和密码时，`MUA_CLIENT_ID` 和 `MUA_CLIENT_SECRET` 可以留空。

有 MUA 接入需求时，按 Union OAuth 文档申请客户端，登记 `APP_ORIGIN` 下的 `/auth/mua/callback`，再填写上述两项。默认以 `sub`（`皮肤站代码:账号编号`）识别账号，`nickname` 用于初始昵称。已有部署如配置了自定义标识字段，升级时保留原 `MUA_ID_FIELD`。 [MUA Union OAuth 文档](https://docs.mualliance.cn/dev/union/oauth)

### 登录城市识别

可以通过可信反向代理或 IP 查询服务识别登录城市。

- **可信反向代理**。在 `TRUST_PROXY` 中填写 Node.js 直接连接到的代理 IP。代理可提供 `CF-IPCity`、`CF-IPCountry` 和可选的 `CF-Region-Code` 或 `CF-Region`。代理需覆盖或移除访客自行提交的定位请求头。
- **IP 查询服务**。将 `GEOIP_URL` 设为包含 `{ip}` 的 HTTPS 地址。接口返回 `city`、两字母国家代码 `country_code`，以及可选的 `region_code` 或 `region`。服务使用直连 IP，或可信代理提供的 `CF-Connecting-IP`、`X-Real-IP`。

地图优先使用生效的临时地点和计划时段。没有匹配时段时，依次使用最近一次识别到的登录城市、常驻地和老家。

## 开发和数据来源

运行 `npm test` 执行测试。地点判定和资料公开规则见 [项目规格](SPEC.md)，小程序导入步骤见 [QQ 小程序原型](qq-miniprogram/README.md)。

- 静态底图来自 Natural Earth 1:110m Land。 [Natural Earth 使用条款](https://www.naturalearthdata.com/about/terms-of-use/)
- 城市目录来自 GeoNames 的 `cities5000.zip` 和 `admin1CodesASCII.txt`，并补充了常用中文地名。 [GeoNames 数据及署名](https://www.geonames.org/export)

底图和城市目录随项目提供。要更新数据，将 Natural Earth 的 `ne_110m_land.geojson` 保存为 `land.geojson`，与上述两个 GeoNames 文件放在同一目录，然后运行 `python scripts/prepare-geography.py <数据目录>`。
