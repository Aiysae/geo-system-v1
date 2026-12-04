// electron-builder afterAllArtifactBuild; the release workflow builds with --publish never
// and uploads only after this verification hook has completed on the native OS.
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

function assertInternal(env, cfg, argv) {
  if (env.SHITU_DESKTOP_INTERNAL_UNSIGNED !== "1") return false
  const modes = argv.flatMap((v,i) => ["--publish","-p"].includes(v) ? [argv[i+1]] : v.startsWith("--publish=") ? [v.slice(10)] : v.startsWith("-p=") ? [v.slice(3)] : [])
  const never = modes.length > 0 && modes.every(mode => mode === "never")
  if (env.CI || env.GITHUB_ACTIONS || !never || cfg?.forceCodeSigning !== false) {
    throw Error("Unsigned builds require a local, explicit --publish never and forceCodeSigning=false.")
  }
  return true
}
function run(file, args, extra = {}) {
  return execFileSync(file, args, { encoding:"utf8", env:{...process.env,...extra}, stdio:["ignore","pipe","pipe"] })
}
async function verify(result) {
  if (assertInternal(process.env,result.configuration,process.argv)) return []
  const files=result.artifactPaths.filter(p=>/\.(exe|dmg|zip)$/i.test(p))
  if (!files.length) return [] // --dir: no installer or updater payload
  for (const file of files) {
    if (file.toLowerCase().endsWith(".exe")) {
      const expected=String(process.env.SHITU_DESKTOP_WINDOWS_SIGNER_SHA256 || "").toUpperCase()
      if (process.platform !== "win32" || !/^[0-9A-F]{64}$/.test(expected)) throw Error("Windows release requires a native runner and an approved SHA-256 signer fingerprint.")
      const script = "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:SHITU_RELEASE_FILE; if ($s.Status -ne 'Valid') { exit 1 }; $h=[Security.Cryptography.SHA256]::Create(); [BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData)).Replace('-','')"
      if (run("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{SHITU_RELEASE_FILE:file}).trim() !== expected) throw Error("Installer signer differs from approved identity.")
      continue
    }
    const expected=process.env.SHITU_DESKTOP_APPLE_TEAM_ID || ""
    if (process.platform !== "darwin" || !/^[A-Z0-9]{10}$/.test(expected)) throw Error("macOS release requires a native runner and an approved Developer ID team.")
    const verifyMac = (target, requireTicket = true) => {
      run("/usr/bin/codesign",["--verify","--deep","--strict","-R",`anchor apple generic and certificate leaf[subject.OU] = "${expected}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,target])
      if (requireTicket) run("/usr/bin/xcrun",["stapler","validate",target])
    }
    if (file.toLowerCase().endsWith(".dmg")) { verifyMac(file, false); continue } // CI notarizes and staples the DMG before uploading
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"shitu-verify-release-"))
    try {
      run("/usr/bin/ditto",["-x","-k",file,tmp])
      const apps=fs.readdirSync(tmp,{withFileTypes:true}).filter(f=>f.isDirectory()&&f.name.endsWith(".app"))
      if (apps.length!==1) throw Error("Expected one application in updater archive.")
      verifyMac(path.join(tmp,apps[0].name))
    } finally { fs.rmSync(tmp,{recursive:true,force:true}) }
  }
  return []
}
module.exports = verify
module.exports.assertInternal = assertInternal
