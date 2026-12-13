const fs = require("fs");
const path = require("path");
const os = require("os");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

function getDbPath() {
  const url = process.env.DATABASE_URL || "file:./data/finance.db";
  // Strip file: prefix and query params
  return url.replace(/^file:/, "").split("?")[0];
}

function snapshotPath() {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(os.tmpdir(), `fintrack-backup-${ts}.db`);
}

async function createSnapshot() {
  const src = path.resolve(path.join(__dirname, "../../"), getDbPath());
  const dest = snapshotPath();
  fs.copyFileSync(src, dest);
  return dest;
}

// Split a UNC destination like "\\\\nas.local\\backups\\fintrack" (or with
// forward slashes) into the share root the SMB client connects to and the
// sub-folder inside it the file is written to.
function parseUncPath(input) {
  const cleaned = String(input || "").trim().replace(/\//g, "\\").replace(/^\\+/, "");
  const parts = cleaned.split("\\").filter(Boolean);
  if (parts.length < 2) {
    throw new Error('SMB path must be a UNC path like \\\\host\\share\\folder');
  }
  const host = parts[0];
  const share = parts[1];
  const folders = parts.slice(2); // may be empty
  // smbclient takes commands as one ";"-separated string with quoted names, so
  // a name that could break out of its quotes is refused (none is legal in a
  // Windows path anyway).
  for (const name of [host, share, ...folders]) {
    if (/[";\r\n]/.test(name)) throw new Error(`SMB path contains an unsupported character: ${name}`);
  }
  return { host, share, folders };
}

// SMB's status codes, in words a user can act on.
const SMB_ERRORS = [
  [/NT_STATUS_LOGON_FAILURE|NT_STATUS_WRONG_PASSWORD|NT_STATUS_NO_SUCH_USER/, "SMB login failed — check the username, password and domain"],
  [/NT_STATUS_ACCOUNT_(DISABLED|LOCKED_OUT)/, "SMB account is disabled or locked out"],
  [/NT_STATUS_BAD_NETWORK_NAME/, "SMB share not found — check the share name in the path"],
  [/NT_STATUS_ACCESS_DENIED/, "SMB access denied — the user cannot write to that folder"],
  [/NT_STATUS_(CONNECTION_REFUSED|HOST_UNREACHABLE|NETWORK_UNREACHABLE|IO_TIMEOUT)|Connection to .* failed/, "Could not reach the SMB server — check the host name and that it is online"],
  [/NT_STATUS_(OBJECT_PATH_NOT_FOUND|OBJECT_NAME_INVALID)/, "SMB folder path is invalid"],
  [/NT_STATUS_DISK_FULL/, "The SMB share is full"],
];

function runSmbclient(args, timeoutMs) {
  const { execFile } = require("child_process");
  return new Promise((resolve, reject) => {
    execFile("smbclient", args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout || ""}\n${stderr || ""}`;
      if (err && err.code === "ENOENT") {
        return reject(new Error("smbclient is not installed on the server (it is included in the FinTrack Docker image)"));
      }
      if (err && err.killed) return reject(new Error("SMB backup timed out"));
      resolve({ code: err ? err.code : 0, out });
    });
  });
}

async function uploadSMB(config, filePath) {
  const filename = path.basename(filePath);

  // No credentials → assume the share is already mounted on the host at
  // config.path and a plain file copy reaches it (the original behaviour).
  if (!config.username) {
    const dest = path.join(config.path, filename);
    fs.copyFileSync(filePath, dest);
    return;
  }

  // Credentials given → connect to the share over the network, which is what a
  // container with no mounted drive needs.
  const { host, share, folders } = parseUncPath(config.path);

  // Credentials go in a private temp file, not on the command line where any
  // process listing would show the password.
  const authFile = path.join(os.tmpdir(), `fintrack-smb-${process.pid}-${Date.now()}.auth`);
  const auth = [`username=${config.username}`, `password=${config.password || ""}`];
  if (config.domain) auth.push(`domain=${config.domain}`);
  fs.writeFileSync(authFile, auth.join("\n") + "\n", { mode: 0o600 });

  try {
    // Create each level of the folder (an "already exists" error is harmless),
    // then cd into it and upload. smbclient carries on past a failed mkdir, and
    // a missing folder still fails the cd with a clear status.
    const commands = [];
    let dir = "";
    for (const name of folders) {
      dir = dir ? `${dir}\\${name}` : name;
      commands.push(`mkdir "${dir}"`);
    }
    if (dir) commands.push(`cd "${dir}"`);
    commands.push(`put "${filePath}" "${filename}"`);

    const { code, out } = await runSmbclient(
      [`//${host}/${share}`, "-A", authFile, "-s", "/dev/null", "-c", commands.join("; ")],
      5 * 60 * 1000
    );

    // An existing folder is expected; any other status is a real failure.
    const failure = out.split("\n").find((l) => /NT_STATUS_/.test(l) && !/NT_STATUS_OBJECT_NAME_COLLISION/.test(l))
      || (code !== 0 && !/putting file/i.test(out) ? out.trim().split("\n").pop() : null);
    if (failure) {
      const friendly = SMB_ERRORS.find(([re]) => re.test(failure));
      throw new Error(friendly ? friendly[1] : `SMB upload failed: ${failure.trim()}`);
    }
    if (!/putting file/i.test(out)) throw new Error(`SMB upload did not confirm the file was written: ${out.trim().slice(0, 200)}`);
  } finally {
    try { fs.unlinkSync(authFile); } catch {}
  }
}

async function uploadSFTP(config, filePath) {
  const SftpClient = require("ssh2-sftp-client");
  const sftp = new SftpClient();
  try {
    await sftp.connect({
      host: config.host,
      port: config.port || 22,
      username: config.username,
      password: config.password,
      privateKey: config.privateKey || undefined,
    });
    const remotePath = `${(config.remotePath || "/").replace(/\/$/, "")}/${path.basename(filePath)}`;
    await sftp.put(filePath, remotePath);
  } finally {
    await sftp.end().catch(() => {});
  }
}

async function uploadOneDrive(config, filePath) {
  const axios = require("axios");
  const tokenResp = await axios.post(
    `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`,
    new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }).toString(),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );
  const token = tokenResp.data.access_token;
  const filename = path.basename(filePath);
  const folder = (config.folder || "FinTrack").replace(/^\//, "");
  const fileContent = fs.readFileSync(filePath);
  const driveSegment = config.driveId ? `drives/${config.driveId}` : "me/drive";
  await axios.put(
    `https://graph.microsoft.com/v1.0/${driveSegment}/root:/${folder}/${filename}:/content`,
    fileContent,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    }
  );
}

async function uploadGoogleDrive(config, filePath) {
  const { google } = require("googleapis");
  const serviceAccount = typeof config.serviceAccountJson === "string"
    ? JSON.parse(config.serviceAccountJson)
    : config.serviceAccountJson;

  const auth = new google.auth.JWT(
    serviceAccount.client_email,
    null,
    serviceAccount.private_key,
    ["https://www.googleapis.com/auth/drive.file"]
  );

  const drive = google.drive({ version: "v3", auth });
  const filename = path.basename(filePath);
  const requestBody = { name: filename };
  if (config.folderId) requestBody.parents = [config.folderId];

  await drive.files.create({
    requestBody,
    media: {
      mimeType: "application/x-sqlite3",
      body: fs.createReadStream(filePath),
    },
  });
}

async function runBackup() {
  const configs = await prisma.backupConfig.findMany({ where: { enabled: true } });
  if (configs.length === 0) return;

  let snapshotFile = null;
  try {
    snapshotFile = await createSnapshot();
  } catch (err) {
    console.error("Backup snapshot failed:", err.message);
    return;
  }

  for (const cfg of configs) {
    let status = "success";
    try {
      const config = JSON.parse(cfg.configJson || "{}");
      if (cfg.type === "smb") await uploadSMB(config, snapshotFile);
      else if (cfg.type === "sftp") await uploadSFTP(config, snapshotFile);
      else if (cfg.type === "onedrive") await uploadOneDrive(config, snapshotFile);
      else if (cfg.type === "googledrive") await uploadGoogleDrive(config, snapshotFile);
      else throw new Error(`Unknown backup type: ${cfg.type}`);
    } catch (err) {
      console.error(`Backup "${cfg.label}" failed:`, err.message);
      status = err.message.slice(0, 255);
    }
    await prisma.backupConfig.update({
      where: { id: cfg.id },
      data: { lastRunAt: new Date(), lastStatus: status },
    });
  }

  try { fs.unlinkSync(snapshotFile); } catch {}
}

module.exports = { runBackup, createSnapshot, getDbPath };
