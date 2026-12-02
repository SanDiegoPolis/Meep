import { createHmac } from "node:crypto";
import { digest } from "./store.js";

const json = "application/json; charset=utf-8";
const emailSubject = "面基地图登录验证码";
const hmac = (key, value) => createHmac("sha256", key).update(value).digest();

export function createAuthDelivery(env, request = fetch, clock = Date.now) {
  const delivery = {};
  const emailProvider = env.EMAIL_PROVIDER || "resend";
  if (emailProvider === "resend" && env.RESEND_API_KEY && env.EMAIL_FROM) {
    delivery.email = async (identifier, code) => {
      const response = await post("https://api.resend.com/emails", JSON.stringify({
        from: env.EMAIL_FROM,
        to: [identifier],
        subject: emailSubject,
        text: "你的面基地图登录验证码为 " + code + "，五分钟内有效。",
      }), { Authorization: "Bearer " + env.RESEND_API_KEY });
      if (!response.id) throw new Error("Resend did not accept the email.");
    };
  }
  if (emailProvider === "tencent-ses") {
    const {
      TENCENT_SES_SECRET_ID: secretId,
      TENCENT_SES_SECRET_KEY: secretKey,
      TENCENT_SES_REGION: region,
      TENCENT_SES_TEMPLATE_ID: templateId,
      EMAIL_FROM: from,
    } = env;
    const template = Number(templateId);
    if (secretId && secretKey && region && from && /^\d+$/.test(templateId)
        && Number.isSafeInteger(template) && template > 0) {
      delivery.email = async (identifier, code) => {
        const response = await postTencent({
          service: "ses", action: "SendEmail", version: "2020-10-02", region, secretId, secretKey,
        }, {
          FromEmailAddress: from,
          Destination: [identifier],
          Subject: emailSubject,
          Template: { TemplateID: template, TemplateData: JSON.stringify({ code }) },
          TriggerType: 1,
          Unsubscribe: "0",
        });
        if (!response?.MessageId || response.Error) throw new Error("Tencent SES did not accept the email.");
      };
    }
  }

  const {
    TENCENT_SMS_SECRET_ID: secretId,
    TENCENT_SMS_SECRET_KEY: secretKey,
    TENCENT_SMS_APP_ID: appId,
    TENCENT_SMS_SIGN_NAME: signName,
    TENCENT_SMS_TEMPLATE_ID: templateId,
    TENCENT_SMS_REGION: region = "ap-guangzhou",
  } = env;
  if (secretId && secretKey && appId && signName && templateId) {
    delivery.phone = async (identifier, code) => {
      const response = await postTencent({
        service: "sms", action: "SendSms", version: "2021-01-11", region: region || "ap-guangzhou", secretId, secretKey,
      }, {
        PhoneNumberSet: [identifier], SmsSdkAppId: appId, SignName: signName,
        TemplateId: templateId, TemplateParamSet: [code],
      });
      if (response?.SendStatusSet?.[0]?.Code !== "Ok") throw new Error("Tencent Cloud did not accept the SMS.");
    };
  }
  return delivery;

  async function postTencent({ service, action, version, region, secretId, secretKey }, payload) {
    const timestamp = Math.floor(clock() / 1000);
    const host = service + ".tencentcloudapi.com";
    const body = JSON.stringify(payload);
    const result = await post("https://" + host + "/", body, {
      Authorization: tencentAuthorization({ service, host, action, secretId, secretKey, timestamp }, body),
      "X-TC-Action": action,
      "X-TC-Version": version,
      "X-TC-Timestamp": String(timestamp),
      "X-TC-Region": region,
    });
    return result.Response;
  }

  async function post(url, body, headers) {
    const response = await request(url, {
      method: "POST", headers: { "Content-Type": json, ...headers },
      body, redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Delivery request failed.");
    }
    return response.json();
  }
}

function tencentAuthorization({ service, host, action, secretId, secretKey, timestamp }, body) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const scope = date + "/" + service + "/tc3_request";
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalHeaders = "content-type:" + json + "\nhost:" + host + "\nx-tc-action:" + action.toLowerCase() + "\n";
  const canonical = ["POST", "/", "", canonicalHeaders, signedHeaders, digest(body)].join("\n");
  const toSign = ["TC3-HMAC-SHA256", timestamp, scope, digest(canonical)].join("\n");
  const signingKey = hmac(hmac(hmac("TC3" + secretKey, date), service), "tc3_request");
  const signature = hmac(signingKey, toSign).toString("hex");
  return "TC3-HMAC-SHA256 Credential=" + secretId + "/" + scope
    + ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
}
