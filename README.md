# 面基地图（Meep）

在世界地图上查看社区成员所在的城市、可约状态，以及谁计划来访。

[在线使用](https://meep.donlevin.top/) · [本地运行](#本地运行) · [自托管](#自托管) · [开发与数据](#开发与数据)

## 主要功能

- **世界地图**　按城市显示成员，支持手机双指缩放、一键定位自己的城市和返回所在国视图。
- **同城与来访**　查看当前同城的成员和即将到访的人，点开资料可看具体来访日期。
- **地点与行程**　分别设置老家和常驻地的阳历或农历时段，添加单次或每年重复的外出计划。行程可以生成文案并复制。
- **资料与可见性**　上传头像，选择「随时可约」「请勿打扰」或「隐身」，并控制各项资料的公开范围。
- **账号绑定**　可以把多个登录方式绑定到同一账号。若邮箱、手机号、QQ 或 MUA 已创建独立档案，完成验证或授权后可以选择保留哪份资料，并合并外出计划。
- **更新公告**　GitHub 发布新版本后，成员打开网站时会看到公告。同一账号每个版本只提示一次。

## 本地运行

需要 **Node.js 24 或更新版本**。在项目目录执行以下命令即可启动，无需先安装依赖。

| 想做什么 | 命令 | 数据保存 |
| --- | --- | --- |
| 体验功能 | `npm run demo` | 虚构账号与资料，重启后重置 |
| 注册并保存资料 | `npm start` | 保存到本地 SQLite，重启后仍可使用 |

默认打开 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。演示模式下点「体验成员」或「体验管理员」。若默认端口已占用，演示模式可用 `DEMO_PORT` 改端口，常规模式使用 `PORT`。

在联合测试分支运行 `npm run auth:preview`，打开 [4174 联合测试站](http://127.0.0.1:4174/)。账号和绑定使用独立的内存数据库，支持模拟登录、验证码自动填充、单独解绑、重置全部绑定及重置测试站。可用 `AUTH_PREVIEW_PORT` 改端口。

## 注册与登录

在地图页点「注册」，填写 **2–16 个字符的用户名**和**至少 8 个字符的密码**。用户名支持汉字、英文字母、数字和下划线，登录时不区分英文字母大小写。注册后会引导填写个人资料，昵称可在资料页修改。

忘记密码时，由管理员核实账号归属后运行以下命令。命令会生成新密码，并退出该账号的现有登录会话。

```sh
node --env-file-if-exists=.env server/member.js reset --username member_name
```

使用 systemd 部署时，以服务运行账号在当前发布目录执行，并将 `--env-file` 指向服务的 `shared/.env`。

### 可选登录方式

Meep 默认使用用户名和密码。需要其他方式时，在部署配置中设置 `ENABLE_LEGACY_LOGIN=1`，再填写所选渠道的配置。 [配置示例](.env.example)

- **MUA**　可选的联合认证集成。填写 `MUA_CLIENT_ID` 和 `MUA_CLIENT_SECRET`，在 MUA 应用中登记本站的 `/auth/mua/callback`。登录后可选择验证并绑定邮箱，也可以确认将识别到的学校填入资料。 [MUA 联合认证文档](https://docs.mualliance.cn/zh/dev/union/oauth)
- **QQ**　填写 QQ 互联网站应用的 ID 和密钥，登记本站的 `/auth/qq/callback`。
- **邮箱和手机号**　邮箱验证码支持 Resend 和腾讯云 SES，手机号验证码使用腾讯云短信。使用 SES 时选择 `EMAIL_PROVIDER=tencent-ses`，配置发件地址、地区、密钥及通过审核的验证码模板。 [配置示例](.env.example)

## 自托管

1. 将 [`.env.example`](.env.example) 复制为 `.env`。把 `APP_ORIGIN` 改为实际的 HTTPS 地址，例如 `https://map.example.com`。
2. 运行 `npm start`，将 HTTPS 反向代理指向 `HOST` 和 `PORT` 对应的地址，默认是 `127.0.0.1:4173`。代理需按实际连接协议设置 `X-Forwarded-Proto`。
3. 登录你要设为管理员的账号，在个人资料页底部复制账号标识。将其填入 `ADMIN_ACCOUNTS` 并重启服务，多个标识用英文逗号分隔。

`DATABASE_PATH` 指定 SQLite 文件，默认是 `data/mianji.sqlite`。长期部署时应将数据库放在发布目录之外。备份可使用 SQLite 在线备份，或停止服务后复制整个数据目录。

Linux 部署目录、systemd 和自动发布见 [GitHub Actions 部署指南](deploy/README.md)。

<details>
<summary>登录城市识别</summary>

- **代理提供城市**。在 `TRUST_PROXY` 中填写 Node.js 直接连接到的代理 IP。代理可以传递 `CF-IPCity`、`CF-IPCountry` 和可选的 `CF-Region-Code` 或 `CF-Region`，并覆盖或移除访客传入的同名请求头。
- **查询 IP 城市**。将 `GEOIP_URL` 设为包含 `{ip}` 的 HTTPS 地址。服务返回 `city`、两字母国家代码 `country_code`，以及可选的 `region_code` 或 `region`。IP 来自直连，或由可信代理设置的 `CF-Connecting-IP` 或 `X-Real-IP`。

地图优先使用生效的临时地点和已安排的时段。无匹配时段时，依次使用最近识别的登录城市、常驻地和老家。 [地点判定规则](SPEC.md#城市判定)

</details>

<details>
<summary>部署到 GPT Sites</summary>

将 [Sites 配置示例](.openai/hosting.example.json) 保存为 `.openai/hosting.json`，填写自己的 Sites 项目 ID，并设置 D1 绑定 `DB`。安装开发依赖后运行 `npm run build:sites`，发布 `dist/server/index.js`、站点配置和 [`drizzle/`](drizzle/) 内的数据库迁移。管理员通过站点环境变量 `ADMIN_ACCOUNTS` 指定。

</details>

## 开发与数据

- 运行 `npm test` 执行自动化测试。
- 地图、时段和资料可见性规则见 [项目规格](SPEC.md)。
- 小程序原型的使用方法见 [QQ 小程序说明](qq-miniprogram/README.md)。

底图、城市目录和农历数据随项目提供。 [Natural Earth 底图](https://www.naturalearthdata.com/about/terms-of-use/) · [GeoNames 城市数据](https://www.geonames.org/export) · [香港天文台农历对照表](https://www.hko.gov.hk/sc/gts/time/conversion.htm)

<details>
<summary>重新生成地理和农历数据</summary>

1. **底图与城市目录**。将 Natural Earth 的 `ne_110m_land.geojson` 保存为 `land.geojson`，和 GeoNames 的 `cities5000.zip`、`admin1CodesASCII.txt` 放入同一数据目录。运行 `python scripts/prepare-geography.py <数据目录>`。 [GeoNames 下载](https://download.geonames.org/export/dump/)
2. **中文名与拼音**。同一目录加入 GeoNames 的 `CN.zip`、`HK.zip`、`MO.zip`、`TW.zip`、`alternateNamesV2.zip`、`countryInfo.txt` 和 AreaCity 的 `area-4.csv`。安装 `opencc-python-reimplemented==0.1.7` 和 `pypinyin==0.55.0` 后，运行 `python scripts/localize-chinese-cities.py <数据目录>`。只更新国外城市可加 `--world-only`，输出待补齐的名称可加 `--unresolved <文件>`。 [AreaCity 行政区划目录](https://github.com/xiangyuecn/AreaCity-JsSpider-StatsGov)
3. **城市级归并**。完成上一条后安装 Shapely 2，运行 `python scripts/prepare-chinese-city-tiers.py <geojson.zip> <tw-townships.geojson>`，按行政边界把街道、乡镇归入所属城市。 [amap-shp 区县边界](https://github.com/ZhaJiMan/amap-shp/releases/tag/v2025.12.1) · [乡镇市区界线 GeoJSON](https://geo.maderaojen.me/datasets/tw-townships/releases/v1/2026-07-04.1/data.geojson)
4. **农历对照**。运行 `node scripts/prepare-lunar-calendar.mjs` 更新 1901–2100 年的农历月首索引。 [香港天文台资料](https://www.hko.gov.hk/sc/gts/time/conversion.htm)

中文名生成可选用 `naer-foreign-names.csv` 来补充外国地名。香港地名可额外加入地政总署 `GEO_PLACE_NAME` 的 WGS 84 文件 `hk-places.geojson`，以及 `PLACE_NAME` 表的 `hk-names-*.json` 查询结果。 [外国地名译名数据](https://data.gov.tw/dataset/15211) · [香港地名数据](https://data.gov.hk/sc-data/dataset/hk-landsd-openmap-landsd-geographic-name) · [查询方法](https://portal.csdi.gov.hk/csdi-webpage/doc/GeoSpatialServices/)

国外首都及主要城市的补充名称位于 [`scripts/world-city-translations.json`](scripts/world-city-translations.json)，部分条目使用音译。 [Wikidata GeoNames 编号](https://www.wikidata.org/wiki/Property:P1566) · [Natural Earth 城市数据](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) · [南非政府资料](https://www.gov.za/about-sa/south-africa-glance-1)

</details>
