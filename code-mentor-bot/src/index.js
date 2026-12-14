
import "dotenv/config";

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";

import pino from "pino";
import { parseCommand, handleCommand, handleChat } from "./commands.js";
import {
  getOrCreateStudent,
  processOnboarding
} from "./students.js";

const logger = pino({ level: "silent" });
const cooldowns = new Map();

const cooldownMs = Math.max(
  1000,
  Number(process.env.COOLDOWN_MS || 2500)
);

const allowedGroup = process.env.ALLOWED_GROUP_ID?.trim() || "";

let reconnecting = false;

function getMessageText(message) {
  const m = message.message;
  if (!m) return "";

  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  );
}

function getQuotedText(message) {
  const context =
    message.message?.extendedTextMessage?.contextInfo ||
    message.message?.imageMessage?.contextInfo ||
    message.message?.videoMessage?.contextInfo;

  const quoted = context?.quotedMessage;
  if (!quoted) return "";

  return (
    quoted.conversation ||
    quoted.extendedTextMessage?.text ||
    quoted.imageMessage?.caption ||
    ""
  );
}

function isGroup(jid) {
  return typeof jid === "string" && jid.endsWith("@g.us");
}

function normalizeJid(jid) {
  if (!jid) return "";

  const [user, server] = jid.split("@");

  if (!server) return jid;

  return `${user.split(":")[0]}@${server}`;
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState("./auth");
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });

  sock.ev.on("creds.update", saveCreds);

  let pairingRequested = false;

  sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (connection === "connecting") {
      console.log("جاري الاتصال بواتساب...");
    }

    if (
      connection === "connecting" &&
      !state.creds.registered &&
      process.env.BOT_PHONE_NUMBER?.trim() &&
      !pairingRequested
    ) {
      pairingRequested = true;

      setTimeout(async () => {
        try {
          const phoneNumber = process.env.BOT_PHONE_NUMBER.replace(
            /[^0-9]/g,
            ""
          );

          const code = await sock.requestPairingCode(phoneNumber);

          console.log("\nرمز ربط واتساب: " + code);
          console.log(
            "أدخله في واتساب > الأجهزة المرتبطة > ربط جهاز > الربط برقم الهاتف.\n"
          );
        } catch (error) {
          console.error("تعذر إنشاء رمز الربط:", error.message);
          pairingRequested = false;
        }
      }, 3000);
    }

    if (connection === "open") {
      reconnecting = false;
      console.log("تم الاتصال. البوت جاهز لاستقبال رسائل المجموعة.");
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;

      if (code === DisconnectReason.loggedOut) {
        console.error("تم تسجيل الخروج. أعد ربط الحساب من جديد.");
        process.exit(1);
      }

      if (!reconnecting) {
        reconnecting = true;

        console.log("انقطع الاتصال؛ ستتم محاولة إعادة الاتصال...");

        setTimeout(() => {
          reconnecting = false;

          connect().catch((error) => {
            console.error("فشلت إعادة الاتصال:", error.message);
          });
        }, 3000);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const jid = msg.key.remoteJid;

        if (!isGroup(jid)) continue;
        if (allowedGroup && jid !== allowedGroup) continue;

        const sender = msg.key.participant;
        if (!sender) continue;

        const text = getMessageText(msg).trim();
        if (!text) continue;

        const cooldownKey = `${jid}:${sender}`;
        const now = Date.now();
        const last = cooldowns.get(cooldownKey) || 0;

        if (now - last < cooldownMs) continue;
        cooldowns.set(cooldownKey, now);

        // معرفة هل الرسالة موجهة إلى البوت
        const contextInfo =
          msg.message?.extendedTextMessage?.contextInfo ||
          msg.message?.imageMessage?.contextInfo ||
          msg.message?.videoMessage?.contextInfo;

        const botJids = [
  normalizeJid(sock.user?.id),
  normalizeJid(sock.user?.lid)
].filter(Boolean);

const mentionedJids = contextInfo?.mentionedJid || [];

const isMentioned = mentionedJids.some(
  (mentionedJid) =>
    botJids.includes(normalizeJid(mentionedJid))
);

const isReplyToBot = botJids.includes(
  normalizeJid(contextInfo?.participant)
);

const shouldReply = isMentioned || isReplyToBot;
console.log("Bot ID:", sock.user?.id);
console.log("Bot LID:", sock.user?.lid);
console.log("Quoted participant:", contextInfo?.participant);
console.log("Is mentioned:", isMentioned);
console.log("Is reply:", isReplyToBot);

        const quotedText = getQuotedText(msg);
        const parsed = parseCommand(text);

        // إنشاء ملف العضو أو استرجاعه
        const student = await getOrCreateStudent(sender);

        // معالجة الأوامر التي تبدأ بعلامة !
        if (parsed) {
          const reply = await handleCommand({
            ...parsed,
            quotedText,
            groupId: jid,
            sender
          });

          if (reply) {
            await sock.sendMessage(
              jid,
              { text: reply },
              { quoted: msg }
            );
          }

          continue;
        }

        // تجاهل المحادثات العادية
        if (!shouldReply) continue;

        // تسجيل العضو الجديد
        if (student.onboardingStep !== "completed") {
          const result = await processOnboarding(sender, text);

          if (result.reply) {
            await sock.sendMessage(
              jid,
              { text: result.reply },
              { quoted: msg }
            );
          }

          continue;
        }

        // استقبال الرسائل الموجهة للبوت فقط
        const reply = await handleChat({
          text,
          profile: student,
          quotedText,
          groupId: jid,
          sender
        });

        if (reply) {
          await sock.sendMessage(
            jid,
            { text: reply },
            { quoted: msg }
          );
        }

      } catch (error) {
        console.error(
          "خطأ أثناء معالجة الرسالة:",
          error.message
        );
      }
    }
  });
}

connect().catch((error) => {
  console.error("تعذر تشغيل البوت:", error);
  process.exit(1);
});

