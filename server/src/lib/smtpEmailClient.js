import net from "node:net";
import tls from "node:tls";

const DEFAULT_TIMEOUT_MS = 15000;

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return fallback;
}

function ensureResponseOk(response, allowedCodes, context) {
  if (!response || !Number.isFinite(response.code)) {
    throw new Error(`SMTP ${context} failed: missing response code`);
  }
  if (!allowedCodes.includes(response.code)) {
    throw new Error(
      `SMTP ${context} failed (${response.code}): ${String(response.lines?.join(" | ") || "").trim()}`
    );
  }
}

function sanitizeLine(value) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

function dotStuffLines(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line));
}

function buildMessage({ from, to, subject, text, html }) {
  const date = new Date().toUTCString();
  const safeSubject = sanitizeLine(subject);
  const safeFrom = sanitizeLine(from);
  const safeTo = sanitizeLine(to);
  const textBodyLines = dotStuffLines(text || "");
  const hasHtml = String(html || "").trim().length > 0;
  if (!hasHtml) {
    return [
      `From: ${safeFrom}`,
      `To: ${safeTo}`,
      `Subject: ${safeSubject}`,
      `Date: ${date}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      ...textBodyLines,
    ].join("\r\n");
  }

  const htmlBodyLines = dotStuffLines(html || "");
  const boundary = `bnd_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    `Date: ${date}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    ...textBodyLines,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    ...htmlBodyLines,
    "",
    `--${boundary}--`,
  ].join("\r\n");
}

class SmtpConversation {
  constructor(socket) {
    this.socket = socket;
    this.buffer = "";
    this.lineBuffer = [];
    this.waiting = [];
    this.ready = [];
    this.closed = false;
    this.error = null;

    this.socket.setEncoding("utf8");
    this.socket.on("data", (chunk) => this.onData(chunk));
    this.socket.on("error", (error) => this.onError(error));
    this.socket.on("close", () => this.onClose());
    this.socket.on("end", () => this.onClose());
  }

  onData(chunk) {
    this.buffer += String(chunk || "");
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) break;
      const rawLine = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (!rawLine) continue;
      this.lineBuffer.push(rawLine);
      const match = rawLine.match(/^(\d{3})([\s-])(.*)$/);
      if (!match) continue;
      const separator = match[2];
      if (separator !== " ") continue;
      const response = {
        code: Number(match[1]),
        lines: [...this.lineBuffer],
      };
      this.lineBuffer = [];
      if (this.waiting.length) {
        const resolve = this.waiting.shift();
        resolve(response);
      } else {
        this.ready.push(response);
      }
    }
  }

  onError(error) {
    this.error = error instanceof Error ? error : new Error(String(error || "SMTP socket error"));
    while (this.waiting.length) {
      const resolve = this.waiting.shift();
      resolve(null);
    }
  }

  onClose() {
    this.closed = true;
    while (this.waiting.length) {
      const resolve = this.waiting.shift();
      resolve(null);
    }
  }

  async nextResponse(timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (this.ready.length) {
      return this.ready.shift();
    }
    if (this.error) throw this.error;
    if (this.closed) throw new Error("SMTP socket closed before response");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((fn) => fn !== wrappedResolve);
        reject(new Error("SMTP response timeout"));
      }, timeoutMs);
      const wrappedResolve = (value) => {
        clearTimeout(timer);
        if (this.error) {
          reject(this.error);
          return;
        }
        if (value === null) {
          reject(new Error("SMTP socket closed before response"));
          return;
        }
        resolve(value);
      };
      this.waiting.push(wrappedResolve);
    });
  }

  async sendCommand(command, allowedCodes, context, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.socket.write(`${command}\r\n`);
    const response = await this.nextResponse(timeoutMs);
    ensureResponseOk(response, allowedCodes, context);
    return response;
  }
}

async function connectPlainSocket({ host, port, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("SMTP connection timeout"));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function upgradeToTls(socket, { host, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({
      socket,
      host,
      servername: host,
      minVersion: "TLSv1.2",
      rejectUnauthorized: parseBool(process.env.ALERT_EMAIL_TLS_INSECURE, false) ? false : true,
    });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error("SMTP STARTTLS handshake timeout"));
    }, timeoutMs);
    tlsSocket.once("secureConnect", () => {
      clearTimeout(timer);
      resolve(tlsSocket);
    });
    tlsSocket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export async function sendSmtpEmail({
  host,
  port,
  username,
  password,
  from,
  to,
  subject,
  text,
  html,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = console,
}) {
  const smtpHost = String(host || "").trim();
  const smtpPort = Number(port || 587);
  const smtpUser = String(username || "").trim();
  const smtpPass = String(password || "").replace(/\s+/g, "");
  const mailFrom = String(from || smtpUser).trim();
  const mailTo = String(to || "").trim();
  if (!smtpHost || !Number.isFinite(smtpPort) || smtpPort <= 0) {
    throw new Error("SMTP host/port not configured");
  }
  if (!smtpUser || !smtpPass) {
    throw new Error("SMTP username/password not configured");
  }
  if (!mailTo) {
    throw new Error("Alert recipient email is empty");
  }

  let socket = null;
  let convo = null;
  try {
    socket = await connectPlainSocket({ host: smtpHost, port: smtpPort, timeoutMs });
    convo = new SmtpConversation(socket);
    const greeting = await convo.nextResponse(timeoutMs);
    ensureResponseOk(greeting, [220], "greeting");

    await convo.sendCommand(`EHLO localhost`, [250], "EHLO");
    await convo.sendCommand("STARTTLS", [220], "STARTTLS");

    const tlsSocket = await upgradeToTls(socket, { host: smtpHost, timeoutMs });
    convo = new SmtpConversation(tlsSocket);
    await convo.sendCommand("EHLO localhost", [250], "EHLO (TLS)");
    await convo.sendCommand("AUTH LOGIN", [334], "AUTH LOGIN");
    await convo.sendCommand(Buffer.from(smtpUser, "utf8").toString("base64"), [334], "AUTH USER");
    await convo.sendCommand(Buffer.from(smtpPass, "utf8").toString("base64"), [235], "AUTH PASS");
    await convo.sendCommand(`MAIL FROM:<${mailFrom}>`, [250], "MAIL FROM");
    await convo.sendCommand(`RCPT TO:<${mailTo}>`, [250, 251], "RCPT TO");
    await convo.sendCommand("DATA", [354], "DATA");

    const payload = buildMessage({ from: mailFrom, to: mailTo, subject, text, html });
    convo.socket.write(`${payload}\r\n.\r\n`);
    const queued = await convo.nextResponse(timeoutMs);
    ensureResponseOk(queued, [250], "DATA end");
    await convo.sendCommand("QUIT", [221, 250], "QUIT");
  } catch (error) {
    throw error;
  } finally {
    try {
      convo?.socket?.end();
      convo?.socket?.destroy();
    } catch {
      // best effort close
    }
    if (socket && socket !== convo?.socket) {
      try {
        socket.end();
        socket.destroy();
      } catch {
        // best effort close
      }
    }
    if (logger && typeof logger.debug === "function") {
      logger.debug("[alerts] SMTP send attempt finished");
    }
  }
}
