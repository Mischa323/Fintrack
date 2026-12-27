import { useState, useEffect } from "react";
import GlassCard from "../components/GlassCard";
import api from "../api/client";
import { useAuth } from "../context/AuthContext";
import { users as usersApi, backup as backupApi, version as versionApi, integrations as integrationsApi } from "../api/client";
import { useTheme, THEMES } from "../context/ThemeContext";
import useScanJob from "../hooks/useScanJob";

// ── Help system ───────────────────────────────────────────────

const GUIDES = {
  microsoftSso: {
    title: "Set up Microsoft Single Sign-On",
    intro: "Lets users sign in with a Microsoft / Azure AD account. You need admin access to the Azure Portal.",
    steps: [
      { step: "Open the Azure Portal", detail: "Go to portal.azure.com and sign in as an admin." },
      { step: "Register a new app", detail: 'Navigate to Azure Active Directory → App registrations → New registration. Give it a name like "FinTrack" and leave the default settings.' },
      { step: "Add the redirect URI", detail: 'Under Platform configurations, choose Web and paste the Redirect URI shown in FinTrack (above the form). It must match exactly — including the port number.' },
      { step: "Copy the IDs", detail: "From the Overview page, copy the Application (client) ID and Directory (tenant) ID. Paste both into FinTrack." },
      { step: "Create a client secret", detail: "Go to Certificates & secrets → New client secret. Set an expiry and click Add. Copy the Value immediately — it's only shown once." },
      { step: "Enable and save", detail: 'Paste the secret, check "Enable Microsoft SSO", and click Save.' },
    ],
    note: "If users get an error, double-check that the redirect URI in Azure matches the one shown in FinTrack exactly.",
  },
  googleSso: {
    title: "Set up Google Sign-In",
    intro: "Works for any Google account — personal Gmail or Google Workspace. You need a Google Cloud project (free).",
    steps: [
      { step: "Open Google Cloud Console", detail: "Go to console.cloud.google.com. Create a new project or select an existing one." },
      { step: "Configure the consent screen", detail: "Go to APIs & Services → OAuth consent screen. Choose External so any Google account can sign in. Fill in the app name and your email address." },
      { step: "Create OAuth credentials", detail: "Go to APIs & Services → Credentials → Create credentials → OAuth 2.0 Client ID. Select Web application." },
      { step: "Add the redirect URI", detail: "In Authorized redirect URIs, click Add URI and paste the callback URL shown in FinTrack settings." },
      { step: "Copy the credentials", detail: "After creating, a popup shows your Client ID and Client Secret. Copy both and paste them into FinTrack." },
      { step: "Enable and save", detail: 'Check "Enable Google SSO on the login page" and click Save.' },
    ],
    note: 'While your app is in "Testing" mode in Google Cloud, only added test users can sign in. To allow all Google accounts, go to OAuth consent screen → Publish App.',
  },
  backupSmb: {
    title: "SMB / Network share backup",
    intro: "Copies the database file directly to a Windows network share or any mapped drive.",
    steps: [
      { step: "Create a shared folder", detail: "On your NAS or Windows PC, create a folder and share it over the network." },
      { step: "Enter the destination path", detail: "Paste the full UNC path into FinTrack.", code: "\\\\192.168.1.5\\Backups\\FinTrack" },
      { step: "Add a login", detail: "Enter the share's username and password (and a domain if your NAS uses one). This lets FinTrack connect to the share over the network — needed when it runs in a container with no mounted drive. Leave the login blank only if the share is already mounted on the server at that exact path." },
      { step: "Test it", detail: 'Enable the destination, save, and click "Run backup now".' },
    ],
    note: "Backups are timestamped files — old ones are not deleted automatically.",
  },
  backupSftp: {
    title: "SFTP backup",
    intro: "Uploads the database file to any server with SSH enabled.",
    steps: [
      { step: "Make sure SFTP is available", detail: "The server must have OpenSSH installed and running." },
      { step: "Create a dedicated user (optional)", detail: "For security, create a separate user with write access only to the backup folder." },
      { step: "Enter the host and port", detail: "Use the server's IP or hostname. Default SSH port is 22." },
      { step: "Enter credentials", detail: "Username and password of a user that has write access to the remote path." },
      { step: "Set the remote path", detail: "The directory on the remote server where backups go. It must already exist.", code: "/home/pi/fintrack-backups" },
      { step: "Test it", detail: 'Enable, save, and click "Run backup now" to verify the connection.' },
    ],
    note: "Each backup creates a new timestamped file. Old backups are not deleted automatically.",
  },
  backupOneDrive: {
    title: "OneDrive backup (Business)",
    intro: "Uploads backups to Microsoft 365 / SharePoint using app-only permissions.",
    steps: [
      { step: "Register an Azure app", detail: "In portal.azure.com, go to App registrations → New registration." },
      { step: "Add API permissions", detail: "Go to API permissions → Add a permission → Microsoft Graph → Application permissions → Files.ReadWrite.All. Then grant admin consent." },
      { step: "Create a client secret", detail: "Go to Certificates & secrets → New client secret. Copy the value." },
      { step: "Fill in FinTrack", detail: "Enter the Tenant ID, Client ID, Client Secret, optional Drive ID, and the folder name." },
      { step: "Test it", detail: 'Enable, save, and click "Run backup now".' },
    ],
    note: "Uses application permissions so no user interaction is needed after setup.",
  },
  backupGoogleDrive: {
    title: "Google Drive backup",
    intro: "Uploads backups to a Google Drive folder using a service account.",
    steps: [
      { step: "Create a Google Cloud project", detail: "Go to console.cloud.google.com and create or select a project." },
      { step: "Enable the Drive API", detail: "Go to APIs & Services → Library → search Google Drive API → Enable." },
      { step: "Create a service account", detail: "Go to APIs & Services → Credentials → Create credentials → Service account." },
      { step: "Download a JSON key", detail: "Click the service account → Keys tab → Add key → Create new key → JSON." },
      { step: "Share your backup folder", detail: "In Google Drive, create a folder. Share it with the service account email and give it Editor access." },
      { step: "Get the folder ID", detail: "Open the folder in Drive. Copy the ID from the URL.", code: "drive.google.com/drive/folders/[THIS_IS_THE_ID]" },
      { step: "Paste into FinTrack", detail: "Copy the JSON key contents and paste into the Service account JSON field." },
    ],
  },
  twoFactor: {
    title: "Set up two-factor authentication",
    intro: "Requires a one-time code from your phone at login.",
    steps: [
      { step: "Install an authenticator app", detail: "Download Google Authenticator, Authy, or Microsoft Authenticator." },
      { step: "Click Set up 2FA", detail: "FinTrack generates a secret and shows you a QR code." },
      { step: "Scan the QR code", detail: "Open the authenticator app and scan the QR code." },
      { step: "Enter the 6-digit code", detail: "Type the current code into FinTrack and click Verify & enable." },
      { step: "Done", detail: "Every future login will ask for your password first, then the 6-digit code." },
    ],
    note: "If you lose access to your phone, you will need to disable 2FA manually on the server.",
  },
  jwtSecret: {
    title: "JWT secret",
    intro: "The JWT secret signs login tokens. Changing it immediately invalidates all active sessions.",
    steps: [
      { step: "Leave blank to keep the current secret", detail: "If you don't enter anything, the existing secret is unchanged." },
      { step: "Generate a strong secret", detail: "Use a random string of at least 32 characters.", code: "node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"" },
      { step: "Save and restart", detail: "The new secret takes effect after a server restart. All users will need to sign in again." },
    ],
    note: "Never share or commit this secret.",
  },
  mailbox: {
    title: "Scan a mailbox for invoices & receipts",
    intro: "Connect a Microsoft 365 / Outlook mailbox so FinTrack pulls PDF and image attachments from your mail, reads them with your local AI, and matches them to transactions — the same review inbox as uploaded receipts. Only attachments are read; nothing is sent to any third party.",
    steps: [
      { step: "Register an Azure app", detail: "In portal.azure.com go to App registrations → New registration. Name it e.g. FinTrack Mail. Under Supported account types, pick the option that covers your mailbox (personal Outlook needs \"personal Microsoft accounts\")." },
      { step: "Add the redirect URI", detail: "Under Authentication → Add a platform → Web, paste the Redirect URI shown in FinTrack (below). It must match exactly, including https and any port." },
      { step: "Add the Mail.Read permission", detail: "Go to API permissions → Add a permission → Microsoft Graph → Delegated permissions → Mail.Read. offline_access is requested automatically so FinTrack can refresh access." },
      { step: "Create a client secret", detail: "Certificates & secrets → New client secret. Copy the Value immediately — it is shown once." },
      { step: "Fill in FinTrack", detail: "Paste the Tenant ID (use common for personal accounts), Application (client) ID and the client secret, then Save." },
      { step: "Connect the mailbox", detail: 'Click "Connect mailbox", sign in and approve. You are redirected back here and the status shows Connected.' },
      { step: "Scan", detail: 'Leave auto-scan on to pull new mail on a schedule, or click "Scan now". New documents appear on the Receipts page for review; strong, unambiguous matches are linked automatically.' },
    ],
    note: "FinTrack only ever reads attachments and never sends, deletes or moves mail. A scanned document is never turned into a transaction on its own — you confirm each one on the Receipts page.",
  },
};

function HelpModal({ guide, onClose }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.65)", backdropFilter: "blur(6px)", overflowY: "auto", padding: "24px 16px" }}>
      <div className="glass-strong" onClick={e => e.stopPropagation()} style={{ maxWidth: 480, width: "100%", margin: "0 auto", borderRadius: 16, padding: "22px 24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{guide.title}</h2>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.45)", fontSize: 22, cursor: "pointer", lineHeight: 1, padding: "0 2px", marginLeft: 12 }}>×</button>
        </div>
        {guide.intro && <p style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", margin: "0 0 16px", lineHeight: 1.6 }}>{guide.intro}</p>}
        <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
          {guide.steps.map((s, i) => (
            <li key={i} style={{ display: "flex", gap: 12 }}>
              <span style={{ flexShrink: 0, width: 22, height: 22, borderRadius: "50%", marginTop: 1, background: "rgba(var(--c1),0.2)", border: "1px solid rgba(var(--c1),0.45)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, color: "var(--c1-full)" }}>{i + 1}</span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 2, color: "rgba(255,255,255,0.9)" }}>{s.step}</div>
                {s.detail && <div style={{ fontSize: 12, color: "rgba(255,255,255,0.48)", lineHeight: 1.55 }}>{s.detail}</div>}
                {s.code && <code style={{ display: "inline-block", marginTop: 4, padding: "2px 8px", background: "rgba(0,0,0,0.35)", borderRadius: 4, fontSize: 11, fontFamily: "monospace", wordBreak: "break-all", color: "#a5b4fc" }}>{s.code}</code>}
              </div>
            </li>
          ))}
        </ol>
        {guide.note && (
          <div style={{ marginTop: 16, padding: "9px 12px", borderRadius: 8, background: "rgba(var(--c1),0.08)", border: "1px solid rgba(var(--c1),0.2)", fontSize: 12, color: "rgba(255,255,255,0.48)", lineHeight: 1.55 }}>
            <strong style={{ color: "rgba(255,255,255,0.65)" }}>Note: </strong>{guide.note}
          </div>
        )}
      </div>
    </div>
  );
}

function HelpButton({ guide }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Show guide" style={{ width: 18, height: 18, borderRadius: "50%", flexShrink: 0, background: "rgba(var(--c1),0.15)", border: "1px solid rgba(var(--c1),0.35)", color: "rgba(255,255,255,0.55)", fontSize: 11, fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", lineHeight: 1 }}>?</button>
      {open && <HelpModal guide={guide} onClose={() => setOpen(false)} />}
    </>
  );
}

function SectionTitle({ children, help }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 20 }}>
      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "rgba(255,255,255,0.9)" }}>{children}</h2>
      {help && <HelpButton guide={help} />}
    </div>
  );
}

function Divider() {
  return <div style={{ borderTop: "1px solid rgba(255,255,255,0.07)", margin: "28px 0" }} />;
}

function Field({ label, children, help }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
        {label}{help && <HelpButton guide={help} />}
      </label>
      {children}
    </div>
  );
}

const inp = { width: "100%", padding: "9px 13px", fontSize: 14, boxSizing: "border-box" };
const sel = { ...inp, padding: "9px 10px" };
const labelStyle = { fontSize: 12, color: "rgba(255,255,255,0.5)", fontWeight: 500, marginBottom: 6, display: "block" };

function Alert({ type, message }) {
  if (!message) return null;
  const isError = type === "error";
  return (
    <div style={{ padding: "10px 14px", borderRadius: 10, fontSize: 13, marginBottom: 16, background: isError ? "rgba(239,68,68,0.12)" : "rgba(34,197,94,0.12)", border: `1px solid ${isError ? "rgba(239,68,68,0.3)" : "rgba(34,197,94,0.3)"}`, color: isError ? "#fca5a5" : "#86efac" }}>
      {message}
    </div>
  );
}

// ── Theme Selector ────────────────────────────────────────────
function ThemeSelector() {
  const { theme, setTheme, custom, setCustomColors } = useTheme();
  const savedC1 = custom?.c1 || "#6366f1";
  const savedC2 = custom?.c2 || "#8b5cf6";

  // Selection is staged: presets and custom colors only take effect on Apply,
  // so picking one no longer changes the whole app mid-click.
  const [pending, setPending] = useState(theme);
  const [c1, setC1] = useState(savedC1);
  const [c2, setC2] = useState(savedC2);
  const [justApplied, setJustApplied] = useState(false);

  useEffect(() => { setPending(theme); }, [theme]);

  const colorsChanged = c1 !== savedC1 || c2 !== savedC2;
  const dirty = pending !== theme || (pending === "custom" && colorsChanged);

  const pickColor = (setter) => (e) => {
    setter(e.target.value);
    setPending("custom");
  };

  const apply = () => {
    if (pending === "custom") setCustomColors({ c1, c2 });
    else setTheme(pending);
    setJustApplied(true);
    setTimeout(() => setJustApplied(false), 1800);
  };

  const reset = () => {
    setPending(theme);
    setC1(savedC1);
    setC2(savedC2);
  };

  return (
    <>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px" }}>
        Pick a preset or mix your own accent colors, then press Apply.
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 20 }}>
        {THEMES.map(t => {
          const selected = pending === t.id;
          const active = theme === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setPending(t.id)}
              style={{
                border: `2px solid ${selected ? "rgba(255,255,255,0.75)" : "rgba(255,255,255,0.08)"}`,
                borderRadius: 12, padding: 0, cursor: "pointer", overflow: "hidden",
                background: "none", outline: "none", transition: "border-color 0.2s",
              }}
            >
              <div style={{ height: 64, background: `radial-gradient(ellipse at 20% 30%, ${t.colors[0]}66 0%, transparent 60%), radial-gradient(ellipse at 80% 70%, ${t.colors[1]}55 0%, transparent 55%), ${t.base}` }} />
              <div style={{ padding: "6px 10px 8px", background: "rgba(0,0,0,0.25)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span style={{ fontSize: 12, color: selected ? "#fff" : "rgba(255,255,255,0.55)", fontWeight: selected ? 600 : 400, whiteSpace: "nowrap" }}>
                  {t.label}
                </span>
                {active
                  ? <span style={{ fontSize: 10, color: "#6ee7b7", whiteSpace: "nowrap" }}>in use</span>
                  : <div style={{ display: "flex", gap: 3 }}>{t.colors.slice(0, 3).map((c, i) => <div key={i} style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />)}</div>}
              </div>
            </button>
          );
        })}
      </div>

      <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: 16 }}>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.6)", marginBottom: 10, fontWeight: 500 }}>
          Custom colors
          {theme === "custom" && (
            <span style={{ marginLeft: 8, fontSize: 11, color: "#6ee7b7", background: "rgba(52,211,153,0.15)", padding: "2px 7px", borderRadius: 4 }}>in use</span>
          )}
          {pending === "custom" && theme !== "custom" && (
            <span style={{ marginLeft: 8, fontSize: 11, color: "#c7d2fe", background: "rgba(129,140,248,0.15)", padding: "2px 7px", borderRadius: 4 }}>selected</span>
          )}
        </div>
        <div
          onClick={() => setPending("custom")}
          style={{
            display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center",
            padding: "10px 12px", borderRadius: 10, cursor: "pointer",
            border: `2px solid ${pending === "custom" ? "rgba(255,255,255,0.75)" : "rgba(255,255,255,0.08)"}`,
            transition: "border-color 0.2s",
          }}
        >
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "rgba(255,255,255,0.6)", cursor: "pointer" }}>
            Primary
            <input type="color" value={c1} onChange={pickColor(setC1)} style={{ width: 36, height: 28, borderRadius: 6, border: "1px solid rgba(255,255,255,0.15)", cursor: "pointer", padding: 2, background: "transparent" }} />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "rgba(255,255,255,0.6)", cursor: "pointer" }}>
            Secondary
            <input type="color" value={c2} onChange={pickColor(setC2)} style={{ width: 36, height: 28, borderRadius: 6, border: "1px solid rgba(255,255,255,0.15)", cursor: "pointer", padding: 2, background: "transparent" }} />
          </label>
          <div style={{ width: 48, height: 28, borderRadius: 6, background: `linear-gradient(135deg, ${c1}, ${c2})`, border: "1px solid rgba(255,255,255,0.15)" }} />
          <span style={{ fontSize: 12, color: "rgba(255,255,255,0.3)" }}>preview</span>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 18 }}>
        <button
          className="glass-btn glass-btn-primary"
          style={{ padding: "9px 22px", opacity: dirty ? 1 : 0.5 }}
          onClick={apply}
          disabled={!dirty}
        >
          Apply
        </button>
        {dirty && (
          <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 18px" }} onClick={reset}>
            Cancel
          </button>
        )}
        {justApplied && <span style={{ fontSize: 13, color: "#34d399" }}>✓ Theme applied</span>}
        {dirty && !justApplied && (
          <span style={{ fontSize: 13, color: "rgba(255,255,255,0.4)" }}>Unapplied changes</span>
        )}
      </div>
    </>
  );
}

// ── Change Password ──────────────────────────────────────────
function ChangePassword() {
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [msg, setMsg] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    setMsg(null);
    if (form.newPassword !== form.confirmPassword) return setMsg({ type: "error", text: "Passwords do not match" });
    if (form.newPassword.length < 6) return setMsg({ type: "error", text: "Password must be at least 6 characters" });
    try {
      await api.post("/auth/change-password", { currentPassword: form.currentPassword, newPassword: form.newPassword });
      setMsg({ type: "success", text: "Password updated successfully" });
      setForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
    } catch (err) {
      setMsg({ type: "error", text: err.response?.data?.error || "Failed to change password" });
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <Alert type={msg?.type} message={msg?.text} />
      <Field label="Current password"><input className="glass-input" style={inp} type="password" value={form.currentPassword} onChange={e => setForm(f => ({ ...f, currentPassword: e.target.value }))} /></Field>
      <Field label="New password"><input className="glass-input" style={inp} type="password" value={form.newPassword} onChange={e => setForm(f => ({ ...f, newPassword: e.target.value }))} /></Field>
      <Field label="Confirm new password"><input className="glass-input" style={inp} type="password" value={form.confirmPassword} onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))} /></Field>
      <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }}>Update password</button>
    </form>
  );
}

// ── 2FA Setup ────────────────────────────────────────────────
function TwoFactorSetup({ enabled, onChanged }) {
  const [step, setStep] = useState("idle");
  const [qrCode, setQrCode] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [msg, setMsg] = useState(null);

  async function startSetup() {
    setMsg(null);
    try {
      const res = await api.post("/auth/2fa/generate");
      setQrCode(res.data.qrCode); setSecret(res.data.secret); setStep("scan");
    } catch { setMsg({ type: "error", text: "Failed to generate 2FA secret" }); }
  }

  async function verifyAndEnable(e) {
    e.preventDefault(); setMsg(null);
    try {
      await api.post("/auth/2fa/enable", { totpCode: code });
      setMsg({ type: "success", text: "Two-factor authentication enabled!" });
      setStep("idle"); setCode(""); onChanged();
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Invalid code" }); }
  }

  async function disable(e) {
    e.preventDefault(); setMsg(null);
    try {
      await api.post("/auth/2fa/disable", { password: disablePassword });
      setMsg({ type: "success", text: "Two-factor authentication disabled" });
      setStep("idle"); setDisablePassword(""); onChanged();
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Incorrect password" }); }
  }

  if (enabled) {
    return (
      <>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 20 }}>
          <span style={{ fontSize: 20 }}>✓</span>
          <span style={{ color: "#86efac", fontWeight: 600 }}>Two-factor authentication is enabled</span>
        </div>
        <Alert type={msg?.type} message={msg?.text} />
        {step === "disable" ? (
          <form onSubmit={disable}>
            <Field label="Confirm your password to disable 2FA">
              <input className="glass-input" style={inp} type="password" value={disablePassword} onChange={e => setDisablePassword(e.target.value)} autoFocus />
            </Field>
            <div style={{ display: "flex", gap: 10 }}>
              <button type="submit" className="glass-btn glass-btn-danger" style={{ padding: "9px 20px" }}>Disable 2FA</button>
              <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={() => setStep("idle")}>Cancel</button>
            </div>
          </form>
        ) : (
          <button className="glass-btn glass-btn-danger" style={{ padding: "9px 20px" }} onClick={() => setStep("disable")}>Disable 2FA</button>
        )}
      </>
    );
  }

  return (
    <>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 20px" }}>Add an extra layer of security. You'll need an authenticator app like Google Authenticator or Authy.</p>
      <Alert type={msg?.type} message={msg?.text} />
      {step === "idle" && <button className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }} onClick={startSetup}>Set up 2FA</button>}
      {step === "scan" && (
        <>
          <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 13, marginBottom: 16 }}>Scan this QR code with your authenticator app, then enter the 6-digit code to confirm.</p>
          <div style={{ display: "flex", justifyContent: "center", marginBottom: 20 }}>
            <img src={qrCode} alt="2FA QR code" style={{ borderRadius: 8, background: "#fff", padding: 8 }} />
          </div>
          <details style={{ marginBottom: 20 }}>
            <summary style={{ color: "rgba(255,255,255,0.4)", fontSize: 12, cursor: "pointer" }}>Can't scan? Enter code manually</summary>
            <code style={{ display: "block", marginTop: 8, padding: "8px 12px", background: "rgba(255,255,255,0.05)", borderRadius: 6, fontSize: 13, letterSpacing: 2, wordBreak: "break-all" }}>{secret}</code>
          </details>
          <form onSubmit={verifyAndEnable}>
            <Field label="6-digit verification code">
              <input className="glass-input" style={{ ...inp, letterSpacing: 6, textAlign: "center", fontSize: 20 }} type="text" inputMode="numeric" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} placeholder="000000" autoFocus />
            </Field>
            <div style={{ display: "flex", gap: 10 }}>
              <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }}>Verify &amp; enable</button>
              <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={() => { setStep("idle"); setMsg(null); }}>Cancel</button>
            </div>
          </form>
        </>
      )}
    </>
  );
}

// ── User Management ──────────────────────────────────────────
function UserManagement({ currentUserId }) {
  const [userList, setUserList] = useState([]);
  const [form, setForm] = useState({ username: "", password: "", role: "user" });
  const [msg, setMsg] = useState(null);
  const [loading, setLoading] = useState(false);

  async function load() { try { setUserList(await usersApi.list()); } catch {} }
  useEffect(() => { load(); }, []);

  async function handleCreate(e) {
    e.preventDefault(); setMsg(null); setLoading(true);
    try {
      await usersApi.create(form);
      setMsg({ type: "success", text: `User "${form.username}" created` });
      setForm({ username: "", password: "", role: "user" }); load();
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to create user" }); }
    finally { setLoading(false); }
  }

  async function handleDelete(id, username) {
    if (!confirm(`Delete user "${username}"?`)) return;
    try { await usersApi.remove(id); load(); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to delete user" }); }
  }

  async function handleRoleChange(id, newRole) {
    try { await usersApi.update(id, { role: newRole }); load(); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to update role" }); }
  }

  return (
    <>
      <div style={{ marginBottom: 24, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
              {["Username", "Role", "2FA", "Created", ""].map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", color: "rgba(255,255,255,0.4)", fontWeight: 500 }}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {userList.map(u => (
              <tr key={u.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                <td style={{ padding: "10px 8px" }}>
                  {u.username}
                  {u.id === currentUserId && <span style={{ marginLeft: 6, fontSize: 11, color: "var(--c1-full)" }}>you</span>}
                </td>
                <td style={{ padding: "10px 8px" }}>
                  <select value={u.role} onChange={e => handleRoleChange(u.id, e.target.value)} disabled={u.id === currentUserId}
                    className="glass-input" style={{ padding: "3px 8px", fontSize: 13 }}>
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </td>
                <td style={{ padding: "10px 8px", color: u.twoFactorEnabled ? "#86efac" : "rgba(255,255,255,0.3)" }}>{u.twoFactorEnabled ? "✓ On" : "Off"}</td>
                <td style={{ padding: "10px 8px", color: "rgba(255,255,255,0.4)", fontSize: 12 }}>{new Date(u.createdAt).toLocaleDateString()}</td>
                <td style={{ padding: "10px 8px" }}>
                  {u.id !== currentUserId && <button onClick={() => handleDelete(u.id, u.username)} className="glass-btn glass-btn-danger" style={{ padding: "4px 12px", fontSize: 12 }}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Divider />
      <div style={{ fontSize: 14, fontWeight: 600, color: "rgba(255,255,255,0.7)", marginBottom: 14 }}>Add user</div>
      <Alert type={msg?.type} message={msg?.text} />
      <form onSubmit={handleCreate}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 120px", gap: 10, alignItems: "end" }}>
          <Field label="Username"><input className="glass-input" style={inp} value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} placeholder="username" /></Field>
          <Field label="Password"><input className="glass-input" style={inp} type="password" value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} placeholder="At least 6 characters" /></Field>
          <Field label="Role">
            <select className="glass-input" style={sel} value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))}>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
          </Field>
        </div>
        <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px", marginTop: 8 }} disabled={loading}>{loading ? "Creating…" : "Create user"}</button>
      </form>
    </>
  );
}

// ── Server Config ─────────────────────────────────────────────
function ServerConfig() {
  const [config, setConfig] = useState({ appName: "", defaultCurrency: "", appPort: "", jwtSecret: "", transferDetection: "confirm", loginBlockEnabled: true, loginMaxAttempts: 5, loginBlockMinutes: 15 });
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    api.get("/config").then(res => {
      setConfig({
        appName: res.data.appName ?? "FinTrack", defaultCurrency: res.data.defaultCurrency ?? "EUR",
        appPort: res.data.appPort ?? "", jwtSecret: "", transferDetection: res.data.transferDetection ?? "confirm",
        loginBlockEnabled: res.data.loginBlockEnabled !== false,
        loginMaxAttempts: res.data.loginMaxAttempts ?? 5,
        loginBlockMinutes: res.data.loginBlockMinutes ?? 15,
      });
      setLoaded(true);
    });
  }, []);

  async function handleSubmit(e) {
    e.preventDefault(); setMsg(null);
    try {
      const res = await api.put("/config", {
        appName: config.appName, defaultCurrency: config.defaultCurrency,
        appPort: config.appPort ? Number(config.appPort) : undefined, jwtSecret: config.jwtSecret || undefined,
        loginBlockEnabled: config.loginBlockEnabled,
        loginMaxAttempts: Number(config.loginMaxAttempts) || 5,
        loginBlockMinutes: Number(config.loginBlockMinutes) || 15,
      });
      setMsg({ type: "success", text: res.data.note || "Configuration saved" });
      setConfig(c => ({ ...c, jwtSecret: "" }));
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to save config" }); }
  }

  async function clearBlocks() {
    setMsg(null);
    try {
      const res = await api.post("/config/login-blocks/clear");
      setMsg({ type: "success", text: `Cleared ${res.data.cleared} IP block${res.data.cleared === 1 ? "" : "s"}.` });
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to clear blocks" }); }
  }

  if (!loaded) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  return (
    <form onSubmit={handleSubmit}>
      <div style={{ background: "rgba(var(--c1),0.08)", border: "1px solid rgba(var(--c1),0.2)", borderRadius: 10, padding: "10px 14px", marginBottom: 20, fontSize: 13, color: "rgba(255,255,255,0.55)" }}>
        Port and JWT secret changes require a server restart to take effect.
      </div>
      <Alert type={msg?.type} message={msg?.text} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <Field label="App name"><input className="glass-input" style={inp} value={config.appName} onChange={e => setConfig(c => ({ ...c, appName: e.target.value }))} /></Field>
        <Field label="Default currency"><input className="glass-input" style={inp} value={config.defaultCurrency} onChange={e => setConfig(c => ({ ...c, defaultCurrency: e.target.value.toUpperCase() }))} maxLength={3} placeholder="EUR" /></Field>
        <Field label="Server port"><input className="glass-input" style={inp} type="number" value={config.appPort} onChange={e => setConfig(c => ({ ...c, appPort: e.target.value }))} placeholder="3001" /></Field>
        <Field label="JWT secret (leave blank to keep current)" help={GUIDES.jwtSecret}><input className="glass-input" style={inp} type="password" value={config.jwtSecret} onChange={e => setConfig(c => ({ ...c, jwtSecret: e.target.value }))} placeholder="New secret…" /></Field>
      </div>

      <div style={{ marginTop: 18, paddingTop: 18, borderTop: "1px solid rgba(255,255,255,0.07)" }}>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.6)", fontWeight: 600, marginBottom: 4 }}>
          Login protection (brute-force)
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.45)", marginBottom: 12, lineHeight: 1.6 }}>
          Block an IP address for a while after too many failed sign-in attempts. Blocks lift
          automatically; a correct sign-in resets the counter.
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontSize: 14, marginBottom: 14 }}>
          <input type="checkbox" checked={config.loginBlockEnabled} onChange={e => setConfig(c => ({ ...c, loginBlockEnabled: e.target.checked }))} style={{ width: 16, height: 16, cursor: "pointer" }} />
          Block an IP after too many failed logins
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, opacity: config.loginBlockEnabled ? 1 : 0.45, pointerEvents: config.loginBlockEnabled ? "auto" : "none" }}>
          <Field label="Failed attempts before blocking">
            <input className="glass-input" style={inp} type="number" min="1" max="100" value={config.loginMaxAttempts}
              onChange={e => setConfig(c => ({ ...c, loginMaxAttempts: e.target.value }))} />
          </Field>
          <Field label="Block duration (minutes)">
            <input className="glass-input" style={inp} type="number" min="1" max="1440" value={config.loginBlockMinutes}
              onChange={e => setConfig(c => ({ ...c, loginBlockMinutes: e.target.value }))} />
          </Field>
        </div>

        <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "7px 16px", fontSize: 13, marginTop: 12 }} onClick={clearBlocks}>
          Clear all IP blocks now
        </button>
        <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6, lineHeight: 1.5 }}>
          Locked out yourself? Clear the blocks here from a device that's still signed in — or just wait for the block to lift.
        </div>
      </div>

      <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px", marginTop: 16 }}>Save configuration</button>
    </form>
  );
}

// ── Diagnostics access ────────────────────────────────────────
// A temporary, read-only key for the /diagnostics API, so someone helping to
// troubleshoot an import can inspect the data without your password. Shown once,
// expires on its own, revocable at any time.
function DiagnosticsAccess() {
  const [expiresAt, setExpiresAt] = useState(null);
  const [hours, setHours] = useState(24);
  const [newKey, setNewKey] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const apiBase = `${window.location.origin}/api/diagnostics`;

  useEffect(() => { api.get("/config").then(r => setExpiresAt(r.data.diagnosticsKeyExpiresAt || null)); }, []);

  const create = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.post("/config/diagnostics-key", { hours });
      setNewKey(r.data.key); setExpiresAt(r.data.expiresAt);
    } catch (e) { setMsg({ type: "error", text: e.response?.data?.error || e.message }); }
    finally { setBusy(false); }
  };
  const revoke = async () => {
    setBusy(true); setMsg(null);
    try {
      await api.delete("/config/diagnostics-key");
      setNewKey(null); setExpiresAt(null);
      setMsg({ type: "success", text: "Diagnostics key revoked" });
    } catch (e) { setMsg({ type: "error", text: e.response?.data?.error || e.message }); }
    finally { setBusy(false); }
  };
  const copy = async (text, what) => {
    try { await navigator.clipboard.writeText(text); setMsg({ type: "success", text: `${what} copied` }); }
    catch { setMsg({ type: "error", text: "Copy failed — select the text and copy it by hand" }); }
  };
  const download = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.get("/diagnostics/report", { responseType: "blob" });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fintrack-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setMsg({ type: "error", text: e.response?.data?.error || e.message }); }
    finally { setBusy(false); }
  };

  const code = { fontFamily: "monospace", fontSize: 12, background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "8px 10px", wordBreak: "break-all" };

  return (
    <div>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 13, margin: "0 0 14px", lineHeight: 1.7 }}>
        A temporary, <strong style={{ color: "rgba(255,255,255,0.75)" }}>read-only</strong> key for the diagnostics API
        (<code>{apiBase}</code>). It lets someone helping you check why imported numbers don't add up —
        balance drift, duplicates, double-counted transfers — without your password. It can read but never
        change anything, expires on its own, and you can revoke it here at any time.
      </p>
      <Alert type={msg?.type} message={msg?.text} />

      {expiresAt ? (
        <div style={{ fontSize: 13, color: "#fbbf24", marginBottom: 12 }}>
          🔓 A diagnostics key is active until {new Date(expiresAt).toLocaleString("nl-NL")}.
        </div>
      ) : (
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", marginBottom: 12 }}>🔒 No diagnostics key is active.</div>
      )}

      {newKey && (
        <div style={{ padding: "12px 14px", borderRadius: 10, background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.3)", marginBottom: 14 }}>
          <div style={{ fontSize: 12, color: "#fbbf24", fontWeight: 600, marginBottom: 8 }}>Copy it now — it won't be shown again.</div>
          <div style={code}>{newKey}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} onClick={() => copy(newKey, "Key")}>Copy key</button>
            <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} onClick={() => copy(`${apiBase}\n${newKey}\n`, "URL + key")}>Copy URL + key</button>
          </div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 8, lineHeight: 1.6 }}>
            Send it as the <code>X-Diagnostics-Key</code> header, e.g. <code>curl -H "X-Diagnostics-Key: …" {apiBase}/summary</code>
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select className="glass-input" style={{ ...sel, width: "auto" }} value={hours} onChange={e => setHours(Number(e.target.value))}>
          <option value={1}>Valid 1 hour</option>
          <option value={24}>Valid 24 hours</option>
          <option value={72}>Valid 3 days</option>
          <option value={168}>Valid 7 days</option>
        </select>
        <button type="button" className="glass-btn glass-btn-primary" style={{ padding: "9px 16px" }} onClick={create} disabled={busy}>
          {expiresAt ? "Replace key" : "Create diagnostics key"}
        </button>
        {expiresAt && (
          <button type="button" className="glass-btn glass-btn-danger" style={{ padding: "9px 16px" }} onClick={revoke} disabled={busy}>Revoke</button>
        )}
        <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 16px" }} onClick={download} disabled={busy}>
          ⬇ Download report
        </button>
      </div>
    </div>
  );
}

// ── AI model (Ollama or an OpenAI-compatible provider) ───────
const OPENAI_PRESETS = [
  { label: "OpenAI", url: "https://api.openai.com/v1" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { label: "Groq", url: "https://api.groq.com/openai/v1" },
  { label: "Mistral", url: "https://api.mistral.ai/v1" },
];

function AiConfig() {
  const [config, setConfig] = useState({
    aiProvider: "ollama", aiUrl: "", aiOpenaiUrl: "", aiModel: "", aiVisionModel: "", aiLanguage: "", hasAiApiKey: false,
  });
  const [apiKey, setApiKey] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState(null);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState(null);

  const LANGUAGES = ["Dutch", "English", "German", "French", "Spanish", "Italian"];
  const isOpenAi = config.aiProvider === "openai";
  const set = (k, v) => setConfig((c) => ({ ...c, [k]: v }));

  const check = () => {
    setTesting(true);
    api.get("/ai/status")
      .then((r) => setStatus(r.data))
      .catch((e) => setStatus({ ok: false, error: e.response?.data?.error || e.message }))
      .finally(() => setTesting(false));
  };

  const load = () => api.get("/config").then((r) => {
    setConfig({
      aiProvider: r.data.aiProvider || "ollama",
      aiUrl: r.data.aiUrl ?? "",
      aiOpenaiUrl: r.data.aiOpenaiUrl ?? "",
      aiModel: r.data.aiModel ?? "",
      aiVisionModel: r.data.aiVisionModel ?? "",
      aiLanguage: r.data.aiLanguage ?? "",
      hasAiApiKey: !!r.data.hasAiApiKey,
    });
    setLoaded(true);
  });

  useEffect(() => { load().then(check); }, []);

  const save = async (e) => {
    e?.preventDefault();
    setMsg(null);
    try {
      await api.put("/config", {
        aiProvider: config.aiProvider,
        aiUrl: config.aiUrl,
        aiOpenaiUrl: config.aiOpenaiUrl,
        aiModel: config.aiModel,
        aiVisionModel: config.aiVisionModel,
        aiLanguage: config.aiLanguage,
        // Blank keeps the stored key
        aiApiKey: apiKey || undefined,
      });
      setApiKey("");
      await load();
      setMsg({ type: "success", text: "Saved" });
      check();
    } catch (err) {
      setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" });
    }
  };

  const removeKey = async () => {
    if (!confirm("Remove the stored API key?")) return;
    await api.put("/config", { aiApiKey: null });
    await load();
    check();
  };

  // Switching provider changes which address and models apply. Models of one
  // provider mean nothing to the other, so they are cleared; save to apply.
  const switchProvider = (provider) => {
    if (provider === config.aiProvider) return;
    setConfig((c) => ({ ...c, aiProvider: provider, aiModel: "", aiVisionModel: "" }));
    setStatus(null);
    setMsg({ type: "info", text: "Save to switch, then pick the models." });
  };

  if (!loaded) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  // Status describes the saved provider; while a switch is unsaved, say so
  const statusIsCurrent = status && (status.provider || "ollama") === config.aiProvider;
  const models = statusIsCurrent ? status.models || [] : [];
  // OpenAI-compatible /models does not say which accept images: offer them all
  const visionModels = statusIsCurrent ? (status.visionModels ?? status.models ?? []) : [];

  const providerBtn = (id, label) => {
    const active = config.aiProvider === id;
    return (
      <button type="button" onClick={() => switchProvider(id)} style={{
        flex: 1, padding: "10px 14px", borderRadius: 10, fontSize: 13, cursor: "pointer", textAlign: "left",
        border: active ? "1px solid rgba(129,140,248,0.6)" : "1px solid rgba(255,255,255,0.1)",
        background: active ? "rgba(99,102,241,0.15)" : "rgba(255,255,255,0.03)",
        color: active ? "#c7d2fe" : "rgba(255,255,255,0.6)",
      }}>
        <div style={{ fontWeight: 600 }}>{label}</div>
        <div style={{ fontSize: 12, opacity: 0.75, marginTop: 2 }}>
          {id === "ollama" ? "Runs on your own machine — nothing leaves your network" : "OpenAI, OpenRouter, Groq, Mistral, LM Studio…"}
        </div>
      </button>
    );
  };

  const modelPicker = (key, list, emptyLabel, placeholder) => (
    list.length > 0 ? (
      <select className="glass-input" style={inp} value={config[key]} onChange={(e) => set(key, e.target.value)}>
        <option value="">{emptyLabel}</option>
        {config[key] && !list.includes(config[key]) && <option value={config[key]}>{config[key]}</option>}
        {list.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
    ) : (
      <input className="glass-input" style={inp} value={config[key]} onChange={(e) => set(key, e.target.value)} placeholder={placeholder} />
    )
  );

  return (
    <form onSubmit={save}>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px", lineHeight: 1.7 }}>
        The model FinTrack uses to suggest categories, tidy up imported transaction names and read
        receipts and invoices. Suggestions are always shown for review before anything changes.
      </p>

      <Alert type={msg?.type} message={msg?.text} />

      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
        {providerBtn("ollama", "Ollama (local)")}
        {providerBtn("openai", "OpenAI-compatible API")}
      </div>

      {isOpenAi ? (
        <>
          <div style={{
            marginBottom: 14, padding: "10px 12px", borderRadius: 10, fontSize: 12, lineHeight: 1.6,
            background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)", color: "#fbbf24",
          }}>
            With a hosted provider, the transactions you ask it to label and the receipts and invoices it reads
            are sent to that provider. Choose Ollama to keep everything on your own network.
          </div>
          <Field label="API base URL">
            <input className="glass-input" style={inp} value={config.aiOpenaiUrl} onChange={(e) => set("aiOpenaiUrl", e.target.value)} placeholder="https://api.openai.com/v1" />
          </Field>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "-4px 0 12px" }}>
            {OPENAI_PRESETS.map((p) => (
              <button key={p.label} type="button" className="glass-btn glass-btn-ghost" style={{ padding: "3px 10px", fontSize: 12 }}
                onClick={() => set("aiOpenaiUrl", p.url)}>{p.label}</button>
            ))}
          </div>
          <Field label={`API key${config.hasAiApiKey ? " (leave blank to keep current)" : ""}`}>
            <input className="glass-input" style={inp} type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
              placeholder={config.hasAiApiKey ? "••••••••" : "sk-…  (leave empty for a local server without a key)"} autoComplete="new-password" />
          </Field>
          {config.hasAiApiKey && (
            <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "3px 10px", fontSize: 12, margin: "-4px 0 12px" }} onClick={removeKey}>
              Remove stored key
            </button>
          )}
        </>
      ) : (
        <Field label="Ollama address">
          <input className="glass-input" style={inp} value={config.aiUrl} onChange={(e) => set("aiUrl", e.target.value)} placeholder="http://host.docker.internal:11434" />
        </Field>
      )}

      {/* Two models, side by side, each captioned with what it actually does */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginTop: 4 }}>
        <div>
          <div style={labelStyle}>Text model</div>
          {modelPicker("aiModel", models, "Select a model…", isOpenAi ? "gpt-4o-mini" : "llama3.2 or qwen2.5")}
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 6, lineHeight: 1.6 }}>
            Used for <strong style={{ color: "rgba(255,255,255,0.6)" }}>category suggestions</strong>,
            tidying transaction names, and reading <strong style={{ color: "rgba(255,255,255,0.6)" }}>PDF</strong> invoices and payslips.
            {!isOpenAi && " An ordinary text model — not a coder or vision model."}
          </div>
        </div>

        <div>
          <div style={labelStyle}>Vision model</div>
          {modelPicker("aiVisionModel", visionModels, isOpenAi ? "Same as text model" : "None", isOpenAi ? "same as text model" : "qwen3-vl")}
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 6, lineHeight: 1.6 }}>
            Used only for <strong style={{ color: "rgba(255,255,255,0.6)" }}>photographed</strong> receipts.
            {isOpenAi
              ? " Leave on the text model if it reads images (gpt-4o, gpt-4.1, gpt-5 and most current models do)."
              : " Leave empty if you only upload PDFs. Must be able to read images (e.g. qwen3-vl)."}
          </div>
        </div>
      </div>

      {!isOpenAi && (
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", lineHeight: 1.7, margin: "12px 0 16px" }}>
          They are kept separate on purpose: a vision model reasons until it runs out of budget on a
          long document, where the text model returns the right figures in a second.
          {statusIsCurrent && status.ok && status.visionModels?.length === 0 && (
            <span style={{ color: "#fbbf24" }}> None of your models can read images — pull one to scan photos, e.g. <code>ollama pull qwen3-vl:8b</code>.</span>
          )}
        </div>
      )}

      <div style={{ marginTop: isOpenAi ? 14 : 0 }}>
        <Field label="Transaction language">
          <select className="glass-input" style={inp} value={config.aiLanguage} onChange={(e) => set("aiLanguage", e.target.value)}>
            <option value="">Auto-detect (any language)</option>
            {LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </Field>
      </div>
      <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", lineHeight: 1.7, margin: "6px 0 16px" }}>
        A hint about the language your transactions are usually in. Auto-detect handles a mix — a
        Dutch account with German or French purchases works fine either way. Merchant names are
        kept in their own language, never translated.
      </div>

      <div style={{
        marginTop: 6, marginBottom: 16, padding: "12px 14px", borderRadius: 10, fontSize: 13, lineHeight: 1.6,
        background: statusIsCurrent && status.ok ? "rgba(52,211,153,0.1)" : "rgba(251,191,36,0.08)",
        border: `1px solid ${statusIsCurrent && status.ok ? "rgba(52,211,153,0.3)" : "rgba(251,191,36,0.25)"}`,
        color: statusIsCurrent && status.ok ? "#34d399" : "#fbbf24",
      }}>
        {testing
          ? "Checking…"
          : !statusIsCurrent
            ? "Save to connect to the selected provider"
            : status.ok
              ? `Connected — ${status.models.length} model${status.models.length === 1 ? "" : "s"} available`
              : status.error || "Not configured yet"}
      </div>

      {!isOpenAi && (
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", lineHeight: 1.7, marginBottom: 16 }}>
          FinTrack runs in a container, so <code>localhost</code> means the container itself, not your PC.
          Use <code>http://host.docker.internal:11434</code>, or your machine's LAN address such as{" "}
          <code>http://192.168.1.20:11434</code>. Ollama must accept connections from outside localhost —
          set <code>OLLAMA_HOST=0.0.0.0</code> if the address refuses.
        </div>
      )}

      <div style={{ display: "flex", gap: 10 }}>
        <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }}>Save</button>
        <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={check} disabled={testing}>
          {testing ? "Testing…" : "Test connection"}
        </button>
      </div>
    </form>
  );
}

// ── Mailbox → Receipts (Microsoft 365) ───────────────────────
function MailConfig() {
  // The backend sits behind the SPA's /api proxy in every deployment (and in
  // dev via Vite's proxy), so this is the address Microsoft must redirect to.
  const suggestedRedirect = `${window.location.origin}/api/integrations/mail/callback`;

  const [cfg, setCfg] = useState(null);
  const [secret, setSecret] = useState("");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(null); // "save" | "connect" | "disconnect" | "scan"
  const [scanResult, setScanResult] = useState(null);
  const [scanJobId, setScanJobId] = useState(null);
  // The scan runs on the server; follow it here until it ends
  const scanJob = useScanJob(scanJobId, (j) => {
    setScanJobId(null);
    setBusy(null);
    if (j.status === "failed") setMsg({ type: "error", text: j.message || "Scan failed" });
    else setScanResult(j);
    load();
  });

  async function load() {
    const r = await api.get("/config");
    const d = r.data;
    setCfg({
      mailEnabled: d.mailEnabled === true,
      mailAutoScan: d.mailAutoScan !== false,
      mailScanIntervalMinutes: d.mailScanIntervalMinutes ?? 60,
      mailLookbackDays: d.mailLookbackDays ?? 30,
      mailFolder: d.mailFolder || "inbox",
      msGraphTenant: d.msGraphTenant || "",
      msGraphClientId: d.msGraphClientId || "",
      msGraphRedirectUri: d.msGraphRedirectUri || suggestedRedirect,
      hasMsGraphClientSecret: !!d.hasMsGraphClientSecret,
      mailConnected: !!d.mailConnected,
      mailLastScanAt: d.mailLastScanAt,
      mailLastScanStatus: d.mailLastScanStatus,
    });
  }

  useEffect(() => {
    load();
    // Coming back from the Microsoft sign-in: show the outcome, then tidy the URL
    // so a refresh does not repeat the message.
    try {
      const params = new URLSearchParams(window.location.search);
      const outcome = params.get("mail");
      if (outcome === "connected") setMsg({ type: "success", text: "Mailbox connected. Click \"Scan now\" or wait for the next automatic scan." });
      else if (outcome === "error") setMsg({ type: "error", text: `Could not connect the mailbox: ${params.get("msg") || "unknown error"}` });
      if (outcome) window.history.replaceState({}, "", `${window.location.pathname}?tab=mail`);
    } catch {}
  }, []);

  const set = (k, v) => setCfg((c) => ({ ...c, [k]: v }));

  async function save(e) {
    e?.preventDefault();
    setBusy("save"); setMsg(null);
    try {
      await api.put("/config", {
        mailEnabled: cfg.mailEnabled,
        mailAutoScan: cfg.mailAutoScan,
        mailScanIntervalMinutes: cfg.mailScanIntervalMinutes,
        mailLookbackDays: cfg.mailLookbackDays,
        mailFolder: cfg.mailFolder,
        msGraphTenant: cfg.msGraphTenant,
        msGraphClientId: cfg.msGraphClientId,
        msGraphRedirectUri: cfg.msGraphRedirectUri,
        // Blank keeps the stored secret
        msGraphClientSecret: secret || undefined,
      });
      setSecret("");
      await load();
      setMsg({ type: "success", text: "Saved" });
    } catch (err) {
      setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" });
    } finally { setBusy(null); }
  }

  async function connect() {
    setBusy("connect"); setMsg(null);
    try {
      // Save first, so the authorize URL uses what is on screen
      await save();
      const { url } = await integrationsApi.mailConnect();
      window.location.href = url;
    } catch (err) {
      setMsg({ type: "error", text: err.response?.data?.error || "Could not start the sign-in" });
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!confirm("Disconnect the mailbox? Receipts already pulled from mail are kept.")) return;
    setBusy("disconnect"); setMsg(null);
    try { await integrationsApi.mailDisconnect(); await load(); setMsg({ type: "success", text: "Mailbox disconnected" }); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to disconnect" }); }
    finally { setBusy(null); }
  }

  async function scanNow() {
    setBusy("scan"); setMsg(null); setScanResult(null);
    try {
      const r = await integrationsApi.mailScan();
      setScanJobId(r.jobId);
    } catch (err) {
      if (err.response?.status === 409 && err.response.data?.jobId) { setScanJobId(err.response.data.jobId); return; }
      setMsg({ type: "error", text: err.response?.data?.error || "Scan failed" });
      setBusy(null);
    }
  }

  if (!cfg) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  const configured = cfg.msGraphClientId && (cfg.hasMsGraphClientSecret || secret) && cfg.msGraphRedirectUri;

  return (
    <form onSubmit={save}>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px", lineHeight: 1.7 }}>
        Pull invoices and receipts straight from a Microsoft 365 / Outlook mailbox. PDF and image
        attachments are read with your AI model (Settings → AI) and land on the{" "}
        <strong style={{ color: "rgba(255,255,255,0.7)" }}>Receipts</strong> page, where they are matched to
        transactions. Strong, unambiguous matches are linked automatically; the rest wait for you.
      </p>

      <Alert type={msg?.type} message={msg?.text} />

      {/* Connection status */}
      <div style={{
        marginBottom: 18, padding: "12px 14px", borderRadius: 10, fontSize: 13, lineHeight: 1.6,
        background: cfg.mailConnected ? "rgba(52,211,153,0.1)" : "rgba(251,191,36,0.08)",
        border: `1px solid ${cfg.mailConnected ? "rgba(52,211,153,0.3)" : "rgba(251,191,36,0.25)"}`,
        color: cfg.mailConnected ? "#34d399" : "#fbbf24",
      }}>
        {cfg.mailConnected ? "Mailbox connected" : configured ? "Not connected yet — click Connect mailbox" : "Not configured yet — fill in the Azure app details below"}
        {cfg.mailLastScanAt && (
          <div style={{ color: "rgba(255,255,255,0.55)", marginTop: 4 }}>
            Last scan {new Date(cfg.mailLastScanAt).toLocaleString()}{cfg.mailLastScanStatus ? ` — ${cfg.mailLastScanStatus}` : ""}
          </div>
        )}
        {!cfg.mailLastScanAt && cfg.mailLastScanStatus && (
          <div style={{ color: "rgba(255,255,255,0.55)", marginTop: 4 }}>{cfg.mailLastScanStatus}</div>
        )}
      </div>

      {scanJob && scanJob.status === "running" && (
        <div style={{ marginBottom: 18, padding: "12px 14px", borderRadius: 10, fontSize: 13, lineHeight: 1.6, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)" }}>
          <strong>Scanning…</strong>{" "}
          {scanJob.total ? `${scanJob.processed} of ${scanJob.total} documents read, ${scanJob.remaining} to go` : (scanJob.phase || "starting")}
          {scanJob.failed ? `, ${scanJob.failed} failed` : ""}.{" "}
          <a href="/scans" style={{ color: "#a5b4fc" }}>Follow on the Scan status page →</a>
        </div>
      )}

      {scanResult && (
        <div style={{ marginBottom: 18, padding: "12px 14px", borderRadius: 10, fontSize: 13, lineHeight: 1.6, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)" }}>
          <strong>Scan finished:</strong> {scanResult.created} new document{scanResult.created === 1 ? "" : "s"}, {scanResult.linked} linked automatically, {scanResult.skipped} already seen{scanResult.failed ? `, ${scanResult.failed} could not be read` : ""}.
          {scanResult.created > 0 && <> <a href="/receipts" style={{ color: "#a5b4fc" }}>Review on the Receipts page →</a></>}
          {scanResult.errors?.length > 0 && (
            <ul style={{ margin: "8px 0 0", paddingLeft: 18, color: "rgba(255,255,255,0.5)", fontSize: 12 }}>
              {scanResult.errors.slice(0, 5).map((e, i) => <li key={i}>{e.item ? `${e.item}: ` : ""}{e.message}</li>)}
              {scanResult.errors.length > 5 && <li>…and {scanResult.errors.length - 5} more — <a href="/scans" style={{ color: "#a5b4fc" }}>see all on Scan status</a></li>}
            </ul>
          )}
        </div>
      )}

      <Field label="Redirect URI — add this to your Azure app registration (Web platform)">
        <input className="glass-input" style={{ ...inp, fontSize: 13 }} value={cfg.msGraphRedirectUri} onChange={(e) => set("msGraphRedirectUri", e.target.value)} />
      </Field>
      {cfg.msGraphRedirectUri !== suggestedRedirect && (
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", margin: "-6px 0 12px" }}>
          Suggested for this address: <code style={{ userSelect: "all" }}>{suggestedRedirect}</code>{" "}
          <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => set("msGraphRedirectUri", suggestedRedirect)}>Use</button>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="Tenant ID"><input className="glass-input" style={inp} value={cfg.msGraphTenant} onChange={(e) => set("msGraphTenant", e.target.value)} placeholder="common (personal) or your tenant ID" /></Field>
        <Field label="Client ID (Application ID)"><input className="glass-input" style={inp} value={cfg.msGraphClientId} onChange={(e) => set("msGraphClientId", e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
      </div>
      <Field label={`Client secret${cfg.hasMsGraphClientSecret ? " (leave blank to keep current)" : ""}`}>
        <input className="glass-input" style={inp} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={cfg.hasMsGraphClientSecret ? "••••••••" : "Paste client secret…"} autoComplete="new-password" />
      </Field>

      <Divider />

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
        <Field label="Folder"><input className="glass-input" style={inp} value={cfg.mailFolder} onChange={(e) => set("mailFolder", e.target.value)} placeholder="inbox" /></Field>
        <Field label="Look back (days)"><input className="glass-input" style={inp} type="number" min={1} max={365} value={cfg.mailLookbackDays} onChange={(e) => set("mailLookbackDays", e.target.value)} /></Field>
        <Field label="Scan every (minutes)"><input className="glass-input" style={inp} type="number" min={5} max={1440} value={cfg.mailScanIntervalMinutes} onChange={(e) => set("mailScanIntervalMinutes", e.target.value)} /></Field>
      </div>

      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, color: "rgba(255,255,255,0.8)", margin: "6px 0 8px" }}>
        <input type="checkbox" checked={cfg.mailEnabled} onChange={(e) => set("mailEnabled", e.target.checked)} style={{ accentColor: "#818cf8", width: 16, height: 16 }} />
        Enable mailbox scanning
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, color: "rgba(255,255,255,0.8)", marginBottom: 20 }}>
        <input type="checkbox" checked={cfg.mailAutoScan} onChange={(e) => set("mailAutoScan", e.target.checked)} style={{ accentColor: "#818cf8", width: 16, height: 16 }} />
        Scan automatically on the interval above
      </label>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</button>
        {cfg.mailConnected ? (
          <>
            <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={scanNow} disabled={!!busy || !cfg.mailEnabled} title={cfg.mailEnabled ? "" : "Enable mailbox scanning first"}>
              {busy === "scan" ? "Scanning…" : "Scan now"}
            </button>
            <button type="button" className="glass-btn glass-btn-danger" style={{ padding: "9px 20px" }} onClick={disconnect} disabled={!!busy}>Disconnect</button>
          </>
        ) : (
          <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={connect} disabled={!!busy || !configured}>
            {busy === "connect" ? "Redirecting…" : "Connect mailbox"}
          </button>
        )}
      </div>
      {busy === "scan" && (
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 10 }}>
          Each attachment goes through your local model, so a large batch can take a few minutes.
        </div>
      )}
    </form>
  );
}

// ── SSO / Microsoft ──────────────────────────────────────────
function SsoConfig() {
  const [cfg, setCfg] = useState({ oidcEnabled: false, oidcTenantId: "", oidcClientId: "", oidcClientSecret: "", hasOidcClientSecret: false });
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState(null);
  const callbackUrl = `${window.location.protocol}//${window.location.hostname}:3001/auth/oidc/callback`;

  useEffect(() => {
    api.get("/config").then(res => {
      setCfg({ oidcEnabled: res.data.oidcEnabled ?? false, oidcTenantId: res.data.oidcTenantId ?? "", oidcClientId: res.data.oidcClientId ?? "", oidcClientSecret: "", hasOidcClientSecret: res.data.hasOidcClientSecret ?? false });
      setLoaded(true);
    });
  }, []);

  async function handleSubmit(e) {
    e.preventDefault(); setMsg(null);
    try {
      await api.put("/config", { oidcEnabled: cfg.oidcEnabled, oidcTenantId: cfg.oidcTenantId || undefined, oidcClientId: cfg.oidcClientId || undefined, oidcClientSecret: cfg.oidcClientSecret || undefined });
      setMsg({ type: "success", text: "SSO configuration saved" });
      setCfg(c => ({ ...c, oidcClientSecret: "", hasOidcClientSecret: c.hasOidcClientSecret || !!c.oidcClientSecret }));
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" }); }
  }

  if (!loaded) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  return (
    <form onSubmit={handleSubmit}>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 20px" }}>Allow users to sign in with their Microsoft / Azure AD account.</p>
      <Alert type={msg?.type} message={msg?.text} />
      <Field label="Redirect URI — add this to your Azure app registration">
        <div className="glass-input" style={{ ...inp, color: "rgba(255,255,255,0.5)", userSelect: "all", cursor: "text", fontSize: 13 }}>{callbackUrl}</div>
      </Field>
      <Field label="Tenant ID (Directory ID)"><input className="glass-input" style={inp} value={cfg.oidcTenantId} onChange={e => setCfg(c => ({ ...c, oidcTenantId: e.target.value }))} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
      <Field label="Client ID (Application ID)"><input className="glass-input" style={inp} value={cfg.oidcClientId} onChange={e => setCfg(c => ({ ...c, oidcClientId: e.target.value }))} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
      <Field label={`Client secret${cfg.hasOidcClientSecret ? " (leave blank to keep current)" : ""}`}>
        <input className="glass-input" style={inp} type="password" value={cfg.oidcClientSecret} onChange={e => setCfg(c => ({ ...c, oidcClientSecret: e.target.value }))} placeholder={cfg.hasOidcClientSecret ? "••••••••" : "Paste client secret…"} />
      </Field>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, color: "rgba(255,255,255,0.8)", marginBottom: 20 }}>
        <input type="checkbox" checked={cfg.oidcEnabled} onChange={e => setCfg(c => ({ ...c, oidcEnabled: e.target.checked }))} style={{ accentColor: "#818cf8", width: 16, height: 16 }} />
        Enable Microsoft SSO on the login page
      </label>
      <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }}>Save SSO configuration</button>
    </form>
  );
}

// ── SSO / Google ─────────────────────────────────────────────
function GoogleSsoConfig() {
  const [cfg, setCfg] = useState({ googleOidcEnabled: false, googleClientId: "", googleClientSecret: "", hasGoogleClientSecret: false });
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState(null);
  const callbackUrl = `${window.location.protocol}//${window.location.hostname}:3001/auth/google/callback`;

  useEffect(() => {
    api.get("/config").then(res => {
      setCfg({ googleOidcEnabled: res.data.googleOidcEnabled ?? false, googleClientId: res.data.googleClientId ?? "", googleClientSecret: "", hasGoogleClientSecret: res.data.hasGoogleClientSecret ?? false });
      setLoaded(true);
    });
  }, []);

  async function handleSubmit(e) {
    e.preventDefault(); setMsg(null);
    try {
      await api.put("/config", { googleOidcEnabled: cfg.googleOidcEnabled, googleClientId: cfg.googleClientId || undefined, googleClientSecret: cfg.googleClientSecret || undefined });
      setMsg({ type: "success", text: "Google SSO configuration saved" });
      setCfg(c => ({ ...c, googleClientSecret: "", hasGoogleClientSecret: c.hasGoogleClientSecret || !!c.googleClientSecret }));
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" }); }
  }

  if (!loaded) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  return (
    <form onSubmit={handleSubmit}>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 20px" }}>Allow anyone to sign in with their Google account — personal Gmail or Google Workspace.</p>
      <Alert type={msg?.type} message={msg?.text} />
      <Field label="Authorized redirect URI — add this in Google Cloud Console">
        <div className="glass-input" style={{ ...inp, color: "rgba(255,255,255,0.5)", userSelect: "all", cursor: "text", fontSize: 13 }}>{callbackUrl}</div>
      </Field>
      <Field label="Client ID"><input className="glass-input" style={inp} value={cfg.googleClientId} onChange={e => setCfg(c => ({ ...c, googleClientId: e.target.value }))} placeholder="xxxxxxxxxx-xxxx.apps.googleusercontent.com" /></Field>
      <Field label={`Client secret${cfg.hasGoogleClientSecret ? " (leave blank to keep current)" : ""}`}>
        <input className="glass-input" style={inp} type="password" value={cfg.googleClientSecret} onChange={e => setCfg(c => ({ ...c, googleClientSecret: e.target.value }))} placeholder={cfg.hasGoogleClientSecret ? "••••••••" : "Paste client secret…"} />
      </Field>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, color: "rgba(255,255,255,0.8)", marginBottom: 20 }}>
        <input type="checkbox" checked={cfg.googleOidcEnabled} onChange={e => setCfg(c => ({ ...c, googleOidcEnabled: e.target.checked }))} style={{ accentColor: "#818cf8", width: 16, height: 16 }} />
        Enable Google SSO on the login page
      </label>
      <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }}>Save Google SSO configuration</button>
    </form>
  );
}

// ── Backup Manager ────────────────────────────────────────────
const BACKUP_TYPES = [
  { value: "smb", label: "SMB / Network share" },
  { value: "sftp", label: "SFTP" },
  { value: "onedrive", label: "OneDrive (Business)" },
  { value: "googledrive", label: "Google Drive" },
];

function BackupConfigForm({ initial, onSave, onCancel }) {
  const defaultConfig = {
    smb: { path: "", username: "", password: "", domain: "" },
    sftp: { host: "", port: "22", username: "", password: "", remotePath: "/backups" },
    onedrive: { tenantId: "", clientId: "", clientSecret: "", driveId: "", folder: "FinTrack" },
    googledrive: { serviceAccountJson: "", folderId: "" },
  };
  const [label, setLabel] = useState(initial?.label || "");
  const [type, setType] = useState(initial?.type || "sftp");
  const [enabled, setEnabled] = useState(initial?.enabled !== false);
  const [config, setConfig] = useState(() => { if (initial?.configJson) { try { return JSON.parse(initial.configJson); } catch {} } return defaultConfig[initial?.type || "sftp"]; });
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const setField = (key, value) => setConfig(c => ({ ...c, [key]: value }));

  function handleTypeChange(newType) { setType(newType); setConfig(defaultConfig[newType]); }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!label.trim()) return setMsg({ type: "error", text: "Label is required" });
    setSaving(true); setMsg(null);
    try { await onSave({ label, type, enabled, configJson: JSON.stringify(config) }); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" }); }
    finally { setSaving(false); }
  }

  return (
    <form onSubmit={handleSubmit} style={{ background: "rgba(255,255,255,0.03)", borderRadius: 12, padding: 20, border: "1px solid rgba(255,255,255,0.08)" }}>
      <Alert type={msg?.type} message={msg?.text} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
        <Field label="Label"><input className="glass-input" style={inp} value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. NAS backup" /></Field>
        <Field label="Type" help={GUIDES[{ smb: "backupSmb", sftp: "backupSftp", onedrive: "backupOneDrive", googledrive: "backupGoogleDrive" }[type]]}>
          <select className="glass-input" style={sel} value={type} onChange={e => handleTypeChange(e.target.value)}>
            {BACKUP_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
      </div>

      {type === "smb" && (
        <>
          <Field label="Destination path"><input className="glass-input" style={inp} value={config.path || ""} onChange={e => setField("path", e.target.value)} placeholder={"\\\\nas\\share\\backups"} /></Field>
          <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 12, margin: "8px 0 10px" }}>
            Leave the login blank if the share is already mounted on the server. Fill it in to connect to the share directly (needed when FinTrack runs in a container that has no mounted drive).
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            <Field label="Username"><input className="glass-input" style={inp} value={config.username || ""} onChange={e => setField("username", e.target.value)} placeholder="optional" autoComplete="off" /></Field>
            <Field label="Password"><input className="glass-input" style={inp} type="password" value={config.password || ""} onChange={e => setField("password", e.target.value)} placeholder="••••••••" autoComplete="new-password" /></Field>
            <Field label="Domain"><input className="glass-input" style={inp} value={config.domain || ""} onChange={e => setField("domain", e.target.value)} placeholder="WORKGROUP" /></Field>
          </div>
        </>
      )}

      {type === "sftp" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 80px", gap: 10 }}>
          <Field label="Host"><input className="glass-input" style={inp} value={config.host || ""} onChange={e => setField("host", e.target.value)} placeholder="192.168.1.10" /></Field>
          <Field label="Port"><input className="glass-input" style={inp} value={config.port || "22"} onChange={e => setField("port", e.target.value)} /></Field>
          <Field label="Username"><input className="glass-input" style={inp} value={config.username || ""} onChange={e => setField("username", e.target.value)} /></Field>
          <Field label="Password"><input className="glass-input" style={inp} type="password" value={config.password || ""} onChange={e => setField("password", e.target.value)} placeholder="••••••••" /></Field>
          <Field label="Remote path" style={{ gridColumn: "span 2" }}><input className="glass-input" style={inp} value={config.remotePath || "/backups"} onChange={e => setField("remotePath", e.target.value)} /></Field>
        </div>
      )}

      {type === "onedrive" && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <Field label="Tenant ID"><input className="glass-input" style={inp} value={config.tenantId || ""} onChange={e => setField("tenantId", e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
            <Field label="Client ID"><input className="glass-input" style={inp} value={config.clientId || ""} onChange={e => setField("clientId", e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
            <Field label="Client secret"><input className="glass-input" style={inp} type="password" value={config.clientSecret || ""} onChange={e => setField("clientSecret", e.target.value)} placeholder="••••••••" /></Field>
            <Field label="Drive ID (optional)"><input className="glass-input" style={inp} value={config.driveId || ""} onChange={e => setField("driveId", e.target.value)} placeholder="b!abc123..." /></Field>
            <Field label="Folder"><input className="glass-input" style={inp} value={config.folder || "FinTrack"} onChange={e => setField("folder", e.target.value)} /></Field>
          </div>
        </>
      )}

      {type === "googledrive" && (
        <>
          <Field label="Service account JSON key">
            <textarea className="glass-input" style={{ ...inp, height: 120, resize: "vertical", fontFamily: "monospace", fontSize: 12 }} value={config.serviceAccountJson || ""} onChange={e => setField("serviceAccountJson", e.target.value)} placeholder='{"type":"service_account",...}' />
          </Field>
          <Field label="Target folder ID"><input className="glass-input" style={inp} value={config.folderId || ""} onChange={e => setField("folderId", e.target.value)} /></Field>
        </>
      )}

      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, color: "rgba(255,255,255,0.8)", marginTop: 8, marginBottom: 16 }}>
        <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} style={{ accentColor: "#818cf8", width: 16, height: 16 }} />
        Enabled (runs automatically at 2:00 AM daily)
      </label>
      <div style={{ display: "flex", gap: 10 }}>
        <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function BackupManager() {
  const [configs, setConfigs] = useState([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState(null);
  const [running, setRunning] = useState(false);

  async function load() { try { setConfigs(await backupApi.list()); } catch {} }
  useEffect(() => { load(); }, []);

  async function handleRunNow() {
    setRunning(true); setMsg(null);
    try { await backupApi.run(); setMsg({ type: "success", text: "Backup started in the background" }); setTimeout(load, 3000); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to start backup" }); }
    finally { setRunning(false); }
  }

  return (
    <>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px" }}>Automatically back up the SQLite database to one or more destinations daily at 2:00 AM.</p>
      <Alert type={msg?.type} message={msg?.text} />

      {configs.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          {configs.map(cfg => (
            editing?.id === cfg.id ? (
              <BackupConfigForm key={cfg.id} initial={cfg} onSave={async (data) => { await backupApi.update(cfg.id, data); setEditing(null); load(); }} onCancel={() => setEditing(null)} />
            ) : (
              <div key={cfg.id} style={{ background: "rgba(255,255,255,0.04)", borderRadius: 12, padding: "14px 16px", border: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", gap: 12 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>{cfg.label}</span>
                    <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 20, background: cfg.enabled ? "rgba(34,197,94,0.15)" : "rgba(255,255,255,0.06)", color: cfg.enabled ? "#86efac" : "rgba(255,255,255,0.3)" }}>{cfg.enabled ? "enabled" : "disabled"}</span>
                    <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 20, background: "rgba(var(--c1),0.12)", color: "rgba(255,255,255,0.6)" }}>{BACKUP_TYPES.find(t => t.value === cfg.type)?.label || cfg.type}</span>
                  </div>
                  {cfg.lastRunAt && (
                    <div style={{ fontSize: 12, color: cfg.lastStatus === "success" ? "#86efac" : "rgba(239,68,68,0.8)" }}>
                      Last run: {new Date(cfg.lastRunAt).toLocaleString()} — {cfg.lastStatus === "success" ? "✓ OK" : `✗ ${cfg.lastStatus}`}
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="glass-btn glass-btn-ghost" style={{ padding: "6px 14px", fontSize: 13 }} onClick={() => setEditing(cfg)}>Edit</button>
                  <button className="glass-btn glass-btn-danger" style={{ padding: "6px 14px", fontSize: 13 }} onClick={async () => { if (!confirm(`Delete backup destination "${cfg.label}"?`)) return; await backupApi.remove(cfg.id); load(); }}>Delete</button>
                </div>
              </div>
            )
          ))}
        </div>
      )}

      {adding ? (
        <BackupConfigForm onSave={async (data) => { await backupApi.create(data); setAdding(false); load(); }} onCancel={() => setAdding(false)} />
      ) : (
        <div style={{ display: "flex", gap: 10 }}>
          <button className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }} onClick={() => setAdding(true)}>+ Add destination</button>
          {configs.length > 0 && <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={handleRunNow} disabled={running}>{running ? "Running…" : "Run backup now"}</button>}
        </div>
      )}
    </>
  );
}

// ── Main Settings page ───────────────────────────────────────
const NAV_TABS = [
  { id: "appearance", label: "Appearance", icon: "🎨" },
  { id: "security",   label: "Security",   icon: "🔐" },
  { id: "users",      label: "Users",      icon: "👥", adminOnly: true },
  { id: "server",     label: "Server",     icon: "⚙",  adminOnly: true },
  { id: "import",     label: "Import",     icon: "⇪",  adminOnly: true },
  { id: "ai",         label: "AI",         icon: "✨", adminOnly: true },
  { id: "mail",       label: "Mailbox",    icon: "📧", adminOnly: true },
  { id: "sso",        label: "SSO",        icon: "🔑", adminOnly: true },
  { id: "backups",    label: "Backups",    icon: "💾", adminOnly: true },
];

// ── Import defaults ───────────────────────────────────────────
const TRANSFER_OPTIONS = [
  { id: "confirm", label: "Ask me",    desc: "Detect them, I confirm each one" },
  { id: "auto",    label: "Automatic", desc: "Link them during import" },
  { id: "off",     label: "Off",       desc: "Keep as income and expense" },
];

function ImportDefaults() {
  const [cfg, setCfg] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [useLast, setUseLast] = useState(true);
  const [abnAccountId, setAbnAccountId] = useState("");
  const [transfer, setTransfer] = useState("confirm");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const [c, a] = await Promise.all([api.get("/config").then((r) => r.data), api.get("/accounts").then((r) => r.data)]);
    setCfg(c);
    setAccounts(a);
    setUseLast(c.importPrefs?.useLast !== false);
    setAbnAccountId(c.importPrefs?.defaults?.abnAccountId || "");
    setTransfer(c.transferDetection || "confirm");
  };
  useEffect(() => { load().catch(() => setMsg({ type: "error", text: "Could not load settings" })); }, []);

  const save = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      await api.patch("/config/import-prefs", { useLast, defaults: { abnAccountId: abnAccountId || null } });
      await api.put("/config", { transferDetection: transfer });
      await load();
      setMsg({ type: "success", text: "Import defaults saved" });
    } catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed to save" }); }
    finally { setBusy(false); }
  };

  const forgetLast = async () => {
    setMsg(null);
    try { await api.patch("/config/import-prefs", { last: null }); await load(); setMsg({ type: "success", text: "Last import choices forgotten" }); }
    catch (err) { setMsg({ type: "error", text: err.response?.data?.error || "Failed" }); }
  };

  if (!cfg) return <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 14 }}>Loading…</p>;

  const last = cfg.importPrefs?.last || {};
  const nameOf = (id) => accounts.find((a) => a.id === id)?.name;
  const modeLabel = (id) => TRANSFER_OPTIONS.find((m) => m.id === id)?.label;
  const lastBits = [
    last.abnAccountId && nameOf(last.abnAccountId) && `bank statements into “${nameOf(last.abnAccountId)}”`,
    last.transferMode && `transfers: ${modeLabel(last.transferMode)}`,
    last.maybeMapping && Object.keys(last.maybeMapping).length > 0 && `${Object.keys(last.maybeMapping).length} Maybe account${Object.keys(last.maybeMapping).length === 1 ? "" : "s"} mapped`,
  ].filter(Boolean);

  const choice = (active, onClick, title, desc) => (
    <button type="button" onClick={onClick} style={{
      flex: "1 1 200px", padding: "11px 14px", borderRadius: 10, cursor: "pointer", textAlign: "left", fontSize: 13,
      border: `1px solid ${active ? "rgba(129,140,248,0.6)" : "rgba(255,255,255,0.1)"}`,
      background: active ? "rgba(99,102,241,0.18)" : "rgba(255,255,255,0.03)",
      color: active ? "#c7d2fe" : "rgba(255,255,255,0.55)",
    }}>
      <div style={{ fontWeight: 600 }}>{title}</div>
      <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2, lineHeight: 1.4 }}>{desc}</div>
    </button>
  );

  return (
    <form onSubmit={save}>
      <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px", lineHeight: 1.7 }}>
        What the Import page fills in for you. Whatever is filled in can still be changed per import.
      </p>
      <Alert type={msg?.type} message={msg?.text} />

      <label style={labelStyle}>Start each import with</label>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 18 }}>
        {choice(useLast, () => setUseLast(true), "My last choices", "Remembered automatically after every import")}
        {choice(!useLast, () => setUseLast(false), "My defaults", "Always the settings below")}
      </div>

      <div style={{ opacity: useLast ? 0.55 : 1 }}>
        <Field label="Default account for bank statements (ABN AMRO)">
          <select className="glass-input" style={sel} value={abnAccountId} onChange={(e) => setAbnAccountId(e.target.value)}>
            <option value="">The first account</option>
            {accounts.filter((a) => a.type !== "INVESTMENT").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </Field>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", margin: "-8px 0 16px" }}>
          A statement whose IBAN belongs to one of your accounts always goes to that account.
        </div>
      </div>

      <label style={labelStyle}>Transfers between your own accounts</label>
      <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", margin: "0 0 8px", lineHeight: 1.6 }}>
        Moving money between two of your own accounts appears twice in bank data; linking the two
        sides keeps it out of your income and expense totals.
        {useLast && " Used when your last import has no choice yet."}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 18 }}>
        {TRANSFER_OPTIONS.map((m) => (
          <div key={m.id} style={{ flex: "1 1 140px", display: "flex" }}>{choice(transfer === m.id, () => setTransfer(m.id), m.label, m.desc)}</div>
        ))}
      </div>

      <div style={{ padding: "12px 14px", borderRadius: 10, fontSize: 13, lineHeight: 1.6, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", marginBottom: 18, color: "rgba(255,255,255,0.6)" }}>
        <strong style={{ color: "rgba(255,255,255,0.75)" }}>Last import:</strong>{" "}
        {lastBits.length ? lastBits.join(" · ") : "nothing remembered yet"}
        {lastBits.length > 0 && (
          <button type="button" onClick={forgetLast} style={{ marginLeft: 10, background: "none", border: "none", color: "#a5b4fc", cursor: "pointer", fontSize: 13, padding: 0 }}>Forget</button>
        )}
      </div>

      <button type="submit" className="glass-btn glass-btn-primary" style={{ padding: "9px 20px" }} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
    </form>
  );
}

// ── Version / update check ────────────────────────────────────

function VersionInfo() {
  const [info, setInfo] = useState(null);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    versionApi.get().then(setInfo).catch(() => {});
  }, []);

  const runCheck = async () => {
    setChecking(true);
    setResult(null);
    try {
      setResult(await versionApi.check());
    } catch (e) {
      setResult({ error: e.response?.data?.error || e.message });
    } finally {
      setChecking(false);
    }
  };

  if (!info) return null;

  const built = info.buildTime ? new Date(info.buildTime).toLocaleString() : null;

  let message = null;
  if (result?.error) {
    message = { text: result.error, color: "#fbbf24" };
  } else if (result?.updateAvailable) {
    message = { text: `Update available — v${result.latest} has been published`, color: "#fbbf24" };
  } else if (result) {
    message = { text: "You are running the latest version", color: "#34d399" };
  }

  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      gap: 16, flexWrap: "wrap", marginTop: 18, padding: "0 4px",
      fontSize: 13, color: "rgba(255,255,255,0.4)",
    }}>
      <div>
        <span style={{ color: "rgba(255,255,255,0.6)", fontWeight: 600 }}>FinTrack v{info.version}</span>
        {built && <span> · built {built}</span>}
        {message && <span style={{ color: message.color, marginLeft: 10 }}>{message.text}</span>}
      </div>
      <button
        className="glass-btn"
        style={{ padding: "6px 14px", fontSize: 13, opacity: checking ? 0.5 : 1 }}
        onClick={runCheck}
        disabled={checking}
      >
        {checking ? "Checking…" : "Check for updates"}
      </button>
    </div>
  );
}

export default function Settings() {
  const { user, logout } = useAuth();
  const isAdmin = user?.role === "admin";
  // Honour ?tab= so the Microsoft 365 OAuth callback can land straight on the
  // Mailbox tab after redirecting back.
  const initialTab = (() => {
    try {
      const t = new URLSearchParams(window.location.search).get("tab");
      return NAV_TABS.some((x) => x.id === t) ? t : "appearance";
    } catch { return "appearance"; }
  })();
  const [activeTab, setActiveTab] = useState(initialTab);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);

  useEffect(() => {
    if (!user) return;
    api.get("/auth/me").then(res => setTwoFactorEnabled(res.data.twoFactorEnabled));
  }, [user]);

  const tabs = NAV_TABS.filter(t => !t.adminOnly || isAdmin);

  return (
    <div style={{ maxWidth: 640 }}>
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Settings</h1>
        <p style={{ margin: "4px 0 0", color: "rgba(255,255,255,0.45)", fontSize: 14 }}>
          Signed in as <strong style={{ color: "rgba(255,255,255,0.8)" }}>{user?.username}</strong>
          {isAdmin && <span style={{ marginLeft: 8, fontSize: 11, background: "rgba(var(--c1),0.2)", color: "var(--c1-full)", padding: "2px 7px", borderRadius: 4 }}>admin</span>}
        </p>
      </div>

      {/* Tab nav */}
      <div style={{ display: "flex", gap: 6, marginBottom: 20, flexWrap: "wrap" }}>
        {tabs.map(t => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              style={{
                padding: "8px 16px", borderRadius: 12, fontSize: 13, fontWeight: active ? 600 : 400,
                cursor: "pointer", display: "flex", alignItems: "center", gap: 7, transition: "all 0.15s",
                border: active ? "1px solid rgba(129,140,248,0.5)" : "1px solid rgba(255,255,255,0.1)",
                background: active ? "rgba(99,102,241,0.15)" : "rgba(255,255,255,0.04)",
                color: active ? "#c7d2fe" : "rgba(255,255,255,0.5)",
              }}
            >
              <span>{t.icon}</span>{t.label}
            </button>
          );
        })}
      </div>

      {/* Content card */}
      <GlassCard style={{ padding: "28px 28px" }}>
        {activeTab === "appearance" && (
          <>
            <SectionTitle>Appearance</SectionTitle>
            <ThemeSelector />
          </>
        )}

        {activeTab === "security" && (
          <>
            <SectionTitle>Change password</SectionTitle>
            <ChangePassword />
            <Divider />
            <SectionTitle help={GUIDES.twoFactor}>Two-factor authentication</SectionTitle>
            <TwoFactorSetup
              enabled={twoFactorEnabled}
              onChanged={async () => { const res = await api.get("/auth/me"); setTwoFactorEnabled(res.data.twoFactorEnabled); }}
            />
            <Divider />
            <SectionTitle>Session</SectionTitle>
            <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 14, margin: "0 0 16px" }}>
              You are currently signed in. Signing out will require your password to access FinTrack again.
            </p>
            <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 20px" }} onClick={logout}>Sign out</button>
          </>
        )}

        {isAdmin && activeTab === "users" && (
          <>
            <SectionTitle>Users</SectionTitle>
            <UserManagement currentUserId={user?.userId} />
          </>
        )}

        {isAdmin && activeTab === "server" && (
          <>
            <SectionTitle>Server configuration</SectionTitle>
            <ServerConfig />
            <SectionTitle>Diagnostics access</SectionTitle>
            <DiagnosticsAccess />
          </>
        )}

        {isAdmin && activeTab === "import" && (
          <>
            <SectionTitle>Import defaults</SectionTitle>
            <ImportDefaults />
          </>
        )}

        {isAdmin && activeTab === "ai" && (
          <>
            <SectionTitle>AI model</SectionTitle>
            <AiConfig />
          </>
        )}

        {isAdmin && activeTab === "mail" && (
          <>
            <SectionTitle help={GUIDES.mailbox}>Mailbox → Receipts</SectionTitle>
            <MailConfig />
          </>
        )}

        {isAdmin && activeTab === "sso" && (
          <>
            <SectionTitle help={GUIDES.microsoftSso}>Microsoft SSO</SectionTitle>
            <SsoConfig />
            <Divider />
            <SectionTitle help={GUIDES.googleSso}>Google Sign-In</SectionTitle>
            <GoogleSsoConfig />
          </>
        )}

        {isAdmin && activeTab === "backups" && (
          <>
            <SectionTitle>Database backups</SectionTitle>
            <BackupManager />
          </>
        )}
      </GlassCard>

      <VersionInfo />
    </div>
  );
}
