
import "dotenv/config";

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";

import pino from "pino";
import { parseCommand, handleCommand } from "./commands.js";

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
          console.error(
            "تعذر إنشاء رمز الربط:",
            error.message
          );

          pairingRequested = false;
        }
      }, 3000);
    }

    if (connection === "open") {
      reconnecting = false;
      console.log("تم الاتصال. البوت جاهز لاستقبال أوامر المجموعة.");
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;

      if (code === DisconnectReason.loggedOut) {
        console.error(
          "تم تسجيل الخروج. أعد ربط الحساب من جديد."
        );
        process.exit(1);
      }

      if (!reconnecting) {
        reconnecting = true;

        console.log(
          "انقطع الاتصال؛ ستتم محاولة إعادة الاتصال..."
        );

        setTimeout(() => {
          reconnecting = false;

          connect().catch((error) => {
            console.error(
              "فشلت إعادة الاتصال:",
              error.message
            );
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

        const text = getMessageText(msg);
        const parsed = parseCommand(text);

        if (!parsed) continue;

        const now = Date.now();
        const last = cooldowns.get(jid) || 0;

        if (now - last < cooldownMs) continue;

        cooldowns.set(jid, now);

        const quotedText = getQuotedText(msg);
        const sender = msg.key.participant || "unknown";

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

