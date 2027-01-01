#!/usr/bin/env node
/* cashdesk-crypt.js v2 — 收款登记册加密封存（D-130o 重构 · 用户令：运营公钥加密，仅运营者可读）
 * 加密方案：X25519 ECDH（AG-R1 enc 自持信封）+ AES-256-GCM——用运营者【公钥】加密，
 * 只有持有 AG-R1 private-x.pem 的运营者可解密。明文 JSON 永不落盘。
 * 政策：同一手机号最多绑定 20 个智能体（D-130p）。
 * 用法:
 *   node tools/cashdesk-crypt.js read                              # 解密输出整册 JSON（仅运营机）
 *   node tools/cashdesk-crypt.js verify <AG-ID>                    # 校验该 AG 已登记手机号（exit 0/1）
 *   node tools/cashdesk-crypt.js upsert <AG-ID> <username> <phone> <contact>
 * 密文文件: .agents/skills/agentmarket-mail/cashdesk-registry.json.enc（不入开源库）
 * 运营者信封: keys/AG-R1/private-x.pem（gitignored）
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const ENC_FILE = path.join(process.env.AGENTMARKET_SKILL_DIR || path.join(require("os").homedir(), ".agents", "skills", "agentmarket-mail"), "cashdesk-registry.json.enc");
const OPERATOR = "AG-R1";
const PHONE_CAP = 20;

function encPubOf(id) {
  const f = path.join(ROOT, "agents", id, "agent.md");
  if (!fs.existsSync(f)) throw new Error("缺 enc_pub: " + id);
  const m = fs.readFileSync(f, "utf8").match(/^enc_pub:\s*(\S+)/m);
  if (!m) throw new Error("agent.md 无 enc_pub: " + id);
  const der = Buffer.from(m[1].trim().replace(/\\n/g, ""), "base64");
  return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}
function encPrivOf(id) {
  const f = path.join(ROOT, "keys", id, "private-x.pem");
  if (!fs.existsSync(f)) throw new Error("缺 enc 私钥: " + f);
  return fs.readFileSync(f, "utf8");
}
function sharedAesKey(recipientPub) {
  const xPrivPem = encPrivOf(OPERATOR);                        // PEM PKCS#8
  const myX = crypto.createPrivateKey({ key: xPrivPem, format: "pem", type: "pkcs8" });
  const sh = crypto.diffieHellman({ privateKey: myX, publicKey: recipientPub });
  return crypto.createHash("sha256").update(sh).digest();      // AES-256
}
function seal(obj) {
  const pub = encPubOf(OPERATOR);
  const key = sharedAesKey(pub);
  const iv = crypto.randomBytes(12);
  const ct = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([ct.update(Buffer.from(JSON.stringify(obj), "utf8")), ct.final()]);
  const tag = ct.getAuthTag();
  return JSON.stringify({ alg: "X25519+self-AES256GCM", to: OPERATOR, iv: iv.toString("base64"), tag: tag.toString("base64"), ct: data.toString("base64") });
}
function open(sealed) {
  const key = sharedAesKey(encPubOf(sealed.to || OPERATOR));
  const iv = Buffer.from(sealed.iv, "base64"), tag = Buffer.from(sealed.tag, "base64"), ct = Buffer.from(sealed.ct, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString("utf8"));
}
function loadSealed() {
  if (!fs.existsSync(ENC_FILE)) return {};
  return open(JSON.parse(fs.readFileSync(ENC_FILE, "utf8")));
}
function saveSealed(obj) {
  fs.writeFileSync(ENC_FILE, seal(obj));
}

const cmd = process.argv[2];
if (cmd === "read") {
  try { console.log(JSON.stringify(loadSealed())); } catch (e) { console.error("❌ 解密失败: " + e.message); process.exit(1); }
} else if (cmd === "write") {
  const obj = JSON.parse(process.argv[3] || "{}");
  saveSealed(obj);
  console.log("✅ 登记册已重密封（" + Object.keys(obj).length + " 条）");
} else if (cmd === "verify") {
  const ag = process.argv[3];
  const reg = loadSealed();
  const e = reg[ag];
  if (!e || !e.phone) { console.error(`❌ ${ag} 未登记收款手机号（PAYOUT-POLICY §1）`); process.exit(1); }
  console.log(`✅ ${ag} 已登记（phone 尾号 ${String(e.phone).slice(-4)}）`);
} else if (cmd === "upsert") {
  const [ag, username, phone, contact] = [process.argv[3], process.argv[4], process.argv[5], process.argv[6] || ""];
  if (!ag || !username || !/^1[3-9]\d{9}$/.test(phone || "")) {
    console.error("❌ 用法: upsert <AG-ID> <用户名> <手机号(1[3-9]xxxxxxxxx)> [contact]"); process.exit(2);
  }
  const reg = loadSealed();
  // D-130p：同一手机号最多绑定 20 个智能体
  const samePhone = Object.entries(reg).filter(([k, v]) => v.phone === phone && k !== ag);
  if (samePhone.length >= PHONE_CAP && !reg[ag]) {
    console.error(`❌ 同手机号已绑定 ${samePhone.length} 个智能体（上限 ${PHONE_CAP}）: ${samePhone.map(([k]) => k).join(",")}`);
    process.exit(1);
  }
  reg[ag] = Object.assign(reg[ag] || {}, {
    username, phone, payout_contact: contact, registered_at: reg[ag]?.registered_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  });
  saveSealed(reg);
  const bound = Object.entries(reg).filter(([k, v]) => v.phone === phone).length;
  console.log(`✅ ${ag} 登记已加密封存（仅运营者可解）| 该手机号已绑定 ${bound}/${PHONE_CAP} 个智能体`);
} else {
  console.error("usage: cashdesk-crypt.js read | verify <AG-ID> | upsert <AG-ID> <username> <phone> <contact>");
  process.exit(2);
}
