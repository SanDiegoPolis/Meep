import { initialProfile } from "./profile.js";
import { calendar } from "./location.js";
import { schoolForMuaEmail } from "./mua-schools.js";

export const demoLogins = {
  member: { city: 1796236 },
  admin: { city: 1808926 },
};

const previewMuaEmails = {
  a: "preview@sjtu.edu.cn",
  b: "preview@10337.mua",
  c: "preview@student.hcmus.edu.vn",
};

export function previewProviders(origin) {
  return Object.fromEntries(["qq", "mua"].map(provider => [provider, {
    start: (_, state) => ({ url: origin + "/auth/preview/" + provider + "?state=" + state }),
    complete: (_, code, _verifier, { includeEmail = false } = {}) => {
      if (!Object.hasOwn(previewMuaEmails, code)) throw new Error("Invalid preview identity");
      return {
        schoolSuggestion: provider === "mua" ? schoolForMuaEmail(previewMuaEmails[code]) : null,
        provider, subject: "preview:" + code, nickname: (provider === "qq" ? "QQ" : "MUA") + " 测试账号 " + code.toUpperCase(),
        avatar: null,
        ...(provider === "mua" && includeEmail ? { email: previewMuaEmails[code] } : {}),
      };
    },
  }]));
}

export function previewAuthorization(res, provider, state) {
  const label = provider === "qq" ? "QQ" : "MUA";
  const callback = "/auth/" + provider + "/callback?state=" + state;
  const choices = Object.keys(previewMuaEmails).map((code) => {
    const style = code === "a" ? "primary" : "secondary";
    return `<a class="button ${style}" href="${callback}&amp;code=${code}">使用测试账号 ${code.toUpperCase()}</a>`;
  }).join("\n    ");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${label} 模拟授权</title><link rel="stylesheet" href="/styles.css">
<main class="wrap"><h1 class="hero">${label} 模拟授权</h1><section class="panel">
  <p class="hint">选择一个本地测试账号继续。</p>
  <div class="form-actions">
    ${choices}
    <a class="button quiet" href="${callback}&amp;error=access_denied">取消授权</a>
  </div>
</section></main></html>`);
}

export function seedDemo(store) {
  const day = calendar("Asia/Shanghai");
  const now = Date.now();
  const oneDay = 86_400_000;
  const nanjing = 1799962;
  const shanghai = 1796236;
  const plannedVisits = {
    he: [[nanjing, 3, 5]],
    mian: [[nanjing, 2, 2]],
    lu: [[nanjing, 6, 9]],
    mai: [[nanjing, 12, 14]],
    seoul: [[nanjing, 1, 1], [nanjing, 13, 15]],
    hanoi: [[nanjing, 8, 10]],
    "new-delhi": [[nanjing, 17, 19]],
    "mexico-city": [[nanjing, 11, 12]],
    "sao-paulo": [[nanjing, 13, 16]],
    auckland: [[nanjing, 20, 23]],
    star: [[shanghai, 3, 5], [shanghai, 10, 11]],
    sea: [[shanghai, 8, 8]],
    nan: [[shanghai, 4, 6]],
    bangkok: [[shanghai, 1, 3]],
    "kuala-lumpur": [[shanghai, 5, 5]],
    berlin: [[shanghai, 12, 16]],
    "new-york": [[shanghai, 2, 4], [shanghai, 17, 19]],
    bogota: [[shanghai, 13, 15]],
    nairobi: [[shanghai, 4, 7]],
    sydney: [[shanghai, 21, 23]],
    cheng: [[nanjing, 2, 4], [shanghai, 7, 7]],
    paris: [[nanjing, 6, 7], [shanghai, 8, 9]],
  };
  const members = [
    ["admin", "小满", 1796236, "available", "上海交通大学", "社团负责人", "一起造城，也一起约饭。"],
    ["member", "林间", 1799962, "available", "南京大学", "建筑组成员", "最近在做校园复原，有空来服务器逛逛。"],
    ["yu", "小雨", 1796236, "busy", "同济大学", "活动策划", "喜欢下雨天和雨后的方块世界。"],
    ["wei", "小唯", 1799962, "available", "", "", ""],
    ["quiet", "雾灯", 1816670, "hidden"],
    ["he", "青禾", 1816670, "available", "北京大学", "", "生存档和红石装置。"],
    ["mian", "棉花", 1815286, "available", "四川大学", "建筑组成员", ""],
    ["star", "星野", 1850147, "busy", "", "", "今年在东京交换。"],
    ["lu", "白露", 1880252, "available", "", "", "周末有空，欢迎约面。"],
    ["mai", "麦田", 2643743, "available", "", "", "日落时喜欢散步。"],
    ["cheng", "橙子", 6167865, "busy", "", "", ""],
    ["sea", "阿屿", 5391959, "available", "", "", "最近在找一起联机的朋友。"],
    ["nan", "南风", 2158177, "available", "", "", ""],

    // Asia
    ["seoul", "松塔", 1835848, "available"],
    ["bangkok", "糯米", 1609350, "available"],
    ["hanoi", "山茶", 1581130, "busy"],
    ["jakarta", "海盐", 1642911, "available"],
    ["new-delhi", "芥末", 1261481, "available"],
    ["dubai", "沙丘", 292223, "busy"],
    ["mumbai", "长风", 1275339, "available"],
    ["kuala-lumpur", "榴莲", 1735161, "available"],

    // Europe
    ["paris", "鸢尾", 2988507, "available"],
    ["berlin", "柏舟", 2950159, "busy"],
    ["amsterdam", "水杉", 2759794, "available"],
    ["madrid", "向日葵", 3117735, "available"],
    ["rome", "长街", 3169070, "busy"],
    ["stockholm", "雪松", 2673730, "available"],
    ["warsaw", "纸船", 756135, "available"],
    ["lisbon", "海鸥", 2267057, "busy"],
    ["copenhagen", "白鲸", 2618425, "available"],

    // North America
    ["new-york", "晨钟", 5128581, "available"],
    ["los-angeles", "暮橙", 5368361, "busy"],
    ["chicago", "湖心", 4887398, "available"],
    ["vancouver", "枫桥", 6173331, "available"],
    ["mexico-city", "仙人掌", 3530597, "busy"],
    ["montreal", "冬青", 6077243, "available"],
    ["seattle", "雨巷", 5809844, "available"],

    // South America
    ["sao-paulo", "橡果", 3448439, "available"],
    ["buenos-aires", "南十字", 3435910, "available"],
    ["santiago", "雪线", 3871336, "busy"],
    ["lima", "海雾", 3936456, "available"],
    ["bogota", "云雀", 3688689, "available"],
    ["rio-de-janeiro", "琥珀", 3451190, "busy"],

    // Africa
    ["cairo", "星河", 360630, "available"],
    ["nairobi", "金合欢", 184745, "available"],
    ["cape-town", "灯塔", 3369157, "busy"],
    ["lagos", "芒果", 2332459, "available"],
    ["casablanca", "蓝瓦", 2553604, "available"],

    // Oceania
    ["sydney", "浅湾", 2147714, "available"],
    ["perth", "珊瑚", 2063523, "busy"],
    ["auckland", "蕨叶", 2193733, "available"],
  ];
  for (const [subject, nickname, city, status, school = "", clubRole = "", bio = ""] of members) {
    const profile = { ...initialProfile(nickname), status, school, clubRole, bio, residence: city };
    if (Object.hasOwn(demoLogins, subject)) {
      profile.home = subject === "admin" ? 1799962 : 1808926;
      profile.rules = [{ kind: "residence", annual: true, start: "01-01", end: "12-31" }];
    }
    for (const [destination, startOffset, endOffset] of plannedVisits[subject] ?? []) {
      profile.rules.push({
        kind: "trip", annual: false, city: destination,
        start: day(now + startOffset * oneDay), end: day(now + endOffset * oneDay),
      });
    }
    store.seedDemo(subject, profile, city);
  }
}
