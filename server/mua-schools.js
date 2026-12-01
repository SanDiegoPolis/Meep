import { loginIdentifier } from "./password.js";
import moeSchoolCodes from "./data/moe-school-codes.json" with { type: "json" };

const campusDomains = [
  ["sjtu.edu.cn", "上海交通大学"],
  ["nwpu.edu.cn", "西北工业大学"],
  ["csu.edu.cn", "中南大学"],
  ["xidian.edu.cn", "西安电子科技大学"],
  ["nuaa.edu.cn", "南京航空航天大学"],
  ["jnu.edu.cn", "暨南大学"],
  ["cauc.edu.cn", "中国民航大学"],
  ["cpu.edu.cn", "中国药科大学"],
  ["cumt.edu.cn", "中国矿业大学"],
  ["hcmus.edu.vn", "胡志明市国家大学自然科学大学"],
].sort(([left], [right]) => right.length - left.length);

export function schoolForMuaEmail(value) {
  const email = loginIdentifier(value);
  if (!email?.includes("@")) return null;

  const domain = email.split("@")[1];
  const schoolCode = /^([0-9]{5})\.mua$/.exec(domain)?.[1];
  const school = schoolCode
    ? moeSchoolCodes.schools[schoolCode]
    : campusDomains.find(([root]) => domain === root || domain.endsWith("." + root))?.[1];
  return school ? { school, domain } : null;
}
