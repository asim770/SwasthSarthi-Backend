import crypto from "crypto";
import nodemailer from "nodemailer";
import { env } from "@/lib/env";

let cachedTransporter = null;
let cachedConfigHash = null;
let injectedTransporter = null;

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getSmtpConfig() {
    const host = String(process.env.SMTP_HOST || env.SMTP_HOST || "smtp.gmail.com").trim();
    const rawPort = Number(process.env.SMTP_PORT || env.SMTP_PORT || 587);
    const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 587;
    const rawSecure = process.env.SMTP_SECURE !== undefined ? process.env.SMTP_SECURE : env.SMTP_SECURE;
    const secure = rawSecure !== undefined
        ? String(rawSecure).trim().toLowerCase() === "true"
        : port === 465;
    const user = String(process.env.SMTP_USER ?? env.SMTP_USER ?? "").trim();
    const pass = String(process.env.SMTP_PASS ?? env.SMTP_PASS ?? "").replace(/\s+/g, "");
    const rawFrom = String(process.env.EMAIL_FROM ?? env.EMAIL_FROM ?? "").trim();
    const from = rawFrom || (user ? `SwaasthSaarthi <${user}>` : "");
    return { host, port, secure, user, pass, from };
}

export function isSmtpConfigured() {
    if (injectedTransporter)
        return true;
    const cfg = getSmtpConfig();
    return Boolean(cfg.host && cfg.user && cfg.pass && cfg.from);
}

export function setEmailTransporter(customTransporter) {
    injectedTransporter = customTransporter;
}

export function resetEmailTransporter() {
    injectedTransporter = null;
}

export function getEmailTransporter() {
    if (injectedTransporter) {
        return injectedTransporter;
    }
    const cfg = getSmtpConfig();
    if (!cfg.host || !cfg.user || !cfg.pass) {
        throw new Error("Email delivery service is not configured. Supply SMTP_HOST, SMTP_USER, and SMTP_PASS on the server.");
    }
    const fingerprint = crypto
        .createHash("sha256")
        .update(`${cfg.host}:${cfg.port}:${cfg.secure}:${cfg.user}:${cfg.pass}`)
        .digest("hex");
    if (cachedTransporter && cachedConfigHash === fingerprint) {
        return cachedTransporter;
    }
    if (cachedTransporter && typeof cachedTransporter.close === "function") {
        try {
            cachedTransporter.close();
        }
        catch {
            // ignore cleanup errors on old pool
        }
    }
    cachedTransporter = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        pool: true,
        maxConnections: 5,
        maxMessages: 100,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        auth: {
            user: cfg.user,
            pass: cfg.pass,
        },
    });
    cachedConfigHash = fingerprint;
    return cachedTransporter;
}

export async function verifySmtpConnection() {
    if (!isSmtpConfigured()) {
        return { ok: false, configured: false, error: "SMTP credentials are not configured." };
    }
    try {
        const transporter = getEmailTransporter();
        if (typeof transporter.verify === "function") {
            await transporter.verify();
        }
        return { ok: true, configured: true };
    }
    catch (err) {
        return {
            ok: false,
            configured: true,
            error: err instanceof Error ? err.message : "SMTP verification failed.",
        };
    }
}

/**
 * Send a 6-digit Password Reset Verification Code through Gmail SMTP via Nodemailer.
 * Returns the actual Nodemailer send result and never logs OTPs or SMTP credentials.
 */
export async function sendOTPEmail(email, otp, options = {}) {
    const destination = String(email || "").trim().toLowerCase();
    if (!destination || !destination.includes("@")) {
        throw new Error("A valid recipient email address is required.");
    }
    if (!isSmtpConfigured()) {
        throw new Error("Email delivery service is not configured. Missing server SMTP credentials.");
    }
    const cfg = getSmtpConfig();
    const transporter = getEmailTransporter();
    const fromAddress = options.from || cfg.from || (cfg.user ? `SwaasthSaarthi <${cfg.user}>` : "SwaasthSaarthi <no-reply@swaasthsaarthi.local>");
    const expiryMinutes = Math.max(1, Math.ceil((options.ttlSeconds || 300) / 60));
    const userName = options.userName ? String(options.userName).trim() : "";
    const greetingText = userName ? `Hello ${userName},` : "Hello,";
    const greetingHtml = userName ? `Hello ${escapeHtml(userName)},` : "Hello,";
    const safeOtp = escapeHtml(otp);
    const subject = "SwaasthSaarthi - Password Reset Verification Code";

    const text = [
        greetingText,
        "",
        "We received a request to reset the password for your SwaasthSaarthi account.",
        `Your 6-digit password reset verification code is: ${otp}`,
        "",
        `This code expires in ${expiryMinutes} minutes and can only be used once.`,
        "",
        "Security Notice: If you did not request a password reset, please ignore this email. Your existing password remains unchanged.",
        "",
        "— SwaasthSaarthi Healthcare Network",
    ].join("\n");

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SwaasthSaarthi - Password Reset Verification Code</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f0f7f6; margin: 0; padding: 24px 12px; color: #191817;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #d0e5e1; overflow: hidden;">
    <tr>
      <td style="background-color: #0f766e; padding: 22px 28px; text-align: left;">
        <h1 style="color: #ffffff; font-size: 20px; font-weight: 700; margin: 0; letter-spacing: -0.02em;">SwaasthSaarthi</h1>
        <p style="color: #ccfbf1; font-size: 12px; margin: 4px 0 0 0;">Unified Healthcare Network • Account Security</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 28px;">
        <h2 style="font-size: 18px; font-weight: 700; color: #191817; margin: 0 0 12px 0;">Password Reset Request</h2>
        <p style="font-size: 14px; line-height: 1.5; color: #334155; margin-top: 0;">${greetingHtml}</p>
        <p style="font-size: 14px; line-height: 1.5; color: #334155;">
          Use the 6-digit verification code below to confirm your identity and set a new password for your SwaasthSaarthi account:
        </p>

        <div style="background-color: #f0f7f6; border: 1px dashed #0f766e; padding: 18px 24px; text-align: center; margin: 22px 0;">
          <span style="font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace; font-size: 32px; font-weight: 700; color: #0f766e; letter-spacing: 6px;">
            ${safeOtp}
          </span>
        </div>

        <p style="font-size: 13px; color: #475569; margin: 0 0 16px 0;">
          This verification code is valid for <strong>${expiryMinutes} minutes</strong> and can only be used once. Do not share this code with anyone.
        </p>

        <div style="background-color: #f8fafc; border-left: 3px solid #0f766e; padding: 12px 16px; margin-top: 18px;">
          <p style="font-size: 12px; line-height: 1.5; color: #475569; margin: 0;">
            <strong>Security Warning:</strong> If you did not request this password reset, please ignore this email. No changes will be made to your account without verifying this code.
          </p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #f8fafc; padding: 14px 28px; border-top: 1px solid #d0e5e1; text-align: center;">
        <p style="font-size: 11px; color: #64748b; margin: 0;">
          SwaasthSaarthi Unified Healthcare Network • Automated Security Notification
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();

    const info = await transporter.sendMail({
        from: fromAddress,
        to: destination,
        subject,
        text,
        html,
    });

    const accepted = Array.isArray(info?.accepted) && info.accepted.length > 0;
    const hasMessageId = Boolean(info?.messageId);
    if (!accepted && !hasMessageId) {
        throw new Error("SMTP server did not accept the message for delivery.");
    }
    return info;
}

export class SmtpEmailProvider {
    channel = "email";
    name = "SmtpEmailProvider";
    isConfigured() {
        return isSmtpConfigured();
    }
    async sendOtp(params) {
        if (!this.isConfigured()) {
            return {
                success: false,
                channel: this.channel,
                provider: this.name,
                destinationMasked: params.maskedDestination,
                error: "Email delivery service is not configured. Supply SMTP credentials on the server.",
            };
        }
        try {
            const info = await sendOTPEmail(params.destination, params.otp, {
                ttlSeconds: params.ttlSeconds,
                userName: params.userName,
            });
            return {
                success: true,
                channel: this.channel,
                provider: this.name,
                destinationMasked: params.maskedDestination,
                messageId: info?.messageId,
            };
        }
        catch (err) {
            return {
                success: false,
                channel: this.channel,
                provider: this.name,
                destinationMasked: params.maskedDestination,
                error: err instanceof Error ? err.message : "Failed to send verification email via SMTP.",
            };
        }
    }
}
