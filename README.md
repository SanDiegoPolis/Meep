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

网站通过 GitHub 的公开接口读取 Meep 最新正式 Release。登录账号每个版本会收到一次开屏公告，记录存于站点数据库。请求结果缓存五分钟。演示模式重启时会清空示例账号的公告记录。 [GitHub Release 接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)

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

- 邮箱默认使用 Resend，填写 `RESEND_API_KEY` 和 `EMAIL_FROM`。选择腾讯云时，设置 `EMAIL_PROVIDER=tencent-ses`，填写 `TENCENT_SES_SECRET_ID`、`TENCENT_SES_SECRET_KEY`、`TENCENT_SES_REGION`、`TENCENT_SES_TEMPLATE_ID` 和 `EMAIL_FROM`。发件地址和已审核的模板须在同一地域，正文用 `{{code}}` 表示验证码。同一配置也可放在 `.env.auth-test`，用 `AUTH_LIVE_TEST_PORT=4207` 在本机实测。 [Resend 发信文档](https://resend.com/docs/api-reference/emails/send-email) · [腾讯云发信文档](https://cloud.tencent.com/document/api/1288/51034)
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
- 农历月首来自香港特别行政区政府、香港天文台及 DATA.GOV.HK 提供的 1901–2100 年公历与农历对照表。可用 `node scripts/prepare-lunar-calendar.mjs` 更新离线索引。 [香港天文台公历与农历对照表](https://www.hko.gov.hk/sc/gts/time/conversion.htm)

底图和城市目录随项目提供。要更新数据，将 Natural Earth 的 `ne_110m_land.geojson` 保存为 `land.geojson`，与上述两个 GeoNames 文件放在同一目录，然后运行 `python scripts/prepare-geography.py <数据目录>`。

生成简体城市名和拼音时，另将 GeoNames 的 `CN.zip`、`HK.zip`、`MO.zip`、`TW.zip`、`alternateNamesV2.zip` 和 AreaCity 的 `area-4.csv` 放在数据目录。安装 `opencc-python-reimplemented==0.1.7` 和 `pypinyin==0.55.0` 后，运行 `python scripts/localize-chinese-cities.py <数据目录>`。可用 `--unresolved` 输出缺少可靠中文名的条目。 [GeoNames 数据下载](https://download.geonames.org/export/dump/) [AreaCity 行政区划目录](https://github.com/xiangyuecn/AreaCity-JsSpider-StatsGov)

全球首都和人口 50 万以上城市的简体中文名使用同一个生成脚本。数据目录还需包含 GeoNames 的 `countryInfo.txt`，脚本会结合 `cities5000.zip` 中的首都及政府驻地标记。可将公开的外国地名译名 CSV 保存为 `naer-foreign-names.csv`，按原名和坐标补充中文名。只更新国外城市时加 `--world-only`。 [GeoNames 地名分类](https://www.geonames.org/export/codes.html) [国家教育研究院外国地名译名](https://data.gov.tw/dataset/15211)

`scripts/world-city-translations.json` 按 GeoNames 编号收录 Wikidata、Natural Earth 等来源的补充译名，也包含缺少通行译名时使用的音译。人口未达到 50 万的主要城市由 Natural Earth 5.1.2 的世界城市标记或百万人口都会区估算补充。南非三个首都都收录。 [Wikidata 的 GeoNames 编号属性](https://www.wikidata.org/wiki/Property:P1566) [Natural Earth 城市点数据](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) [南非政府资料](https://www.gov.za/about-sa/south-africa-glance-1)

可用香港地政总署地名服务补充香港地名。将 `GEO_PLACE_NAME` 的 WGS 84 GeoJSON 导出为 `hk-places.geojson`，将 ArcGIS REST 的 `PLACE_NAME` 表查询结果保存为 `hk-names-*.json`，一起放进数据目录。 [香港地政总署地名数据](https://data.gov.hk/sc-data/dataset/hk-landsd-openmap-landsd-geographic-name) [查询方式](https://portal.csdi.gov.hk/csdi-webpage/doc/GeoSpatialServices/)

完成地名转换后，用 `python scripts/prepare-chinese-city-tiers.py <geojson.zip> <tw-townships.geojson>` 生成城市级列表和旧地点归属。此步骤需要 Shapely 2，并使用 amap-shp 发布的 WGS84 区县边界、国土测绘中心的乡镇市区界线。地级行政区域和县级市保留，省直辖且无上级城市的县级行政区按其自身显示。边界仅用于离线归并，网站运行时只加载生成的城市目录。 [amap-shp WGS84 边界](https://github.com/ZhaJiMan/amap-shp/releases/tag/v2025.12.1) [乡镇市区界线原始数据](https://data.gov.tw/dataset/7441) [转换后的 GeoJSON](https://geo.maderaojen.me/datasets/tw-townships/releases/v1/2026-07-04.1/data.geojson)
