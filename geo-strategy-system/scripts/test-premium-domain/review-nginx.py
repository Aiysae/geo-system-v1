"""Run the checked-in customer Nginx templates with temporary TLS over loopback.

Uses a cached image only, a private Docker network and explicit curl CA trust.
No public DNS, external ACME, system trust or production listener is changed.
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[2]
IMAGE = "ghcr.io/aiysae/shitu-ai-ui:v0.1.1"
EVIDENCE = Path(sys.argv[1])
EVIDENCE.mkdir(parents=True, exist_ok=True)
HOST = "alpha.brand.example"
name = "geo-domain-review-" + uuid.uuid4().hex[:10]
commands = []


def run(args, check=True):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    commands.append({"command": args, "exitCode": result.returncode, "output": result.stdout})
    if check and result.returncode:
        raise RuntimeError("Command failed: " + " ".join(args) + "\n" + result.stdout)
    return result


with tempfile.TemporaryDirectory(prefix="geo-nginx-review.") as work:
    temp = Path(work)
    run(["openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-sha256", "-days", "1",
         "-subj", "/CN=GEO isolated review CA", "-keyout", str(temp / "ca.key"), "-out", str(temp / "ca.crt")])
    run(["openssl", "req", "-new", "-nodes", "-newkey", "rsa:2048", "-subj", "/CN=" + HOST,
         "-keyout", str(temp / "leaf.key"), "-out", str(temp / "leaf.csr")])
    (temp / "leaf.ext").write_text("subjectAltName=DNS:" + HOST + "\nbasicConstraints=CA:FALSE\n"
                                   "keyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n")
    run(["openssl", "x509", "-req", "-in", str(temp / "leaf.csr"), "-CA", str(temp / "ca.crt"),
         "-CAkey", str(temp / "ca.key"), "-CAcreateserial", "-days", "1", "-sha256",
         "-extfile", str(temp / "leaf.ext"), "-out", str(temp / "leaf.crt")])
    customer = (ROOT / "deploy/nginx/premium-domain.conf.example").read_text()
    default = (ROOT / "deploy/nginx/premium-domain-default.conf.example").read_text()
    (temp / "customer.conf").write_text(customer.replace("www.customer.example", HOST)
        .replace("/etc/letsencrypt/live/" + HOST + "/fullchain.pem", "/fixture/leaf.crt")
        .replace("/etc/letsencrypt/live/" + HOST + "/privkey.pem", "/fixture/leaf.key")
        .replace("/var/www/certbot", "/fixture/acme"))
    (temp / "default.conf").write_text(default)
    (temp / "default-root").mkdir()
    (temp / "default-root/index.html").write_text("UNEXPECTED_DEFAULT_SITE_SENTINEL")
    acme = temp / "acme/.well-known/acme-challenge"
    acme.mkdir(parents=True)
    (acme / "fixture-token").write_text("LOCAL_ACME_CHALLENGE_ONLY")
    # An inherited default root makes fallback routing visible instead of hiding it behind a missing file.
    (temp / "nginx.conf").write_text("""
pid /tmp/nginx.pid;
error_log /dev/stderr info;
events { worker_connections 128; }
http {
  access_log /dev/stdout;
  root /fixture/default-root;
  client_body_temp_path /tmp/client_temp;
  proxy_temp_path /tmp/proxy_temp;
  include /fixture/customer.conf;
  include /fixture/default.conf;
  server {
    listen 127.0.0.1:3000;
    location / {
      default_type application/json;
      return 200 '{"host":"$host","forwardedHost":"$http_x_forwarded_host","proto":"$http_x_forwarded_proto","spoofedSite":"$http_x_geo_custom_site","spoofedHost":"$http_x_geo_custom_host","forwarded":"$http_forwarded","xff":"$http_x_forwarded_for","uri":"$request_uri"}';
    }
  }
}
""")
    network = name + "-net"
    container_started = False
    network_created = False
    report = {"status": "failed", "checks": [], "fixture": "Temporary CA and leaf certificate, explicit curl --cacert; isolated container and loopback ports"}
    try:
        version = run(["docker", "run", "--rm", "--pull=never", "--network", "none", "--entrypoint", "nginx", IMAGE, "-v"])
        report["nginxVersion"] = version.stdout.strip()
        run(["docker", "run", "--rm", "--pull=never", "--network", "none", "--entrypoint", "nginx",
             "-v", str(temp) + ":/fixture:ro", IMAGE, "-t", "-c", "/fixture/nginx.conf"])
        report["checks"].append("Actual customer and default templates pass nginx -t")
        run(["docker", "network", "create", network])
        network_created = True
        run(["docker", "run", "--detach", "--pull=never", "--name", name, "--network", network,
             "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/var/cache/nginx", "-v", str(temp) + ":/fixture:ro",
             "-p", "127.0.0.1::80", "-p", "127.0.0.1::443", "--entrypoint", "nginx", IMAGE,
             "-c", "/fixture/nginx.conf", "-g", "daemon off;"])
        container_started = True
        run(["docker", "inspect", "--format", "{{json .State}}", name])
        http_port = run(["docker", "port", name, "80/tcp"]).stdout.strip().split(":")[-1]
        tls_port = run(["docker", "port", name, "443/tcp"]).stdout.strip().split(":")[-1]
        time.sleep(0.3)

        def curl(route="/", tls=True, hostname=HOST, headers=None, check=True):
            port = tls_port if tls else http_port
            args = ["curl", "--silent", "--show-error", "--noproxy", "*", "--max-time", "10",
                    "--resolve", hostname + ":" + port + ":127.0.0.1", "-D", str(temp / "headers"),
                    "-o", str(temp / "body"), "-w", "%{http_code}"]
            if tls:
                args += ["--cacert", str(temp / "ca.crt")]
            for key, value in (headers or {}).items():
                args += ["-H", key + ": " + value]
            args += [("https://" if tls else "http://") + hostname + ":" + port + route]
            result = run(args, check=check)
            return result, (temp / "body").read_text() if (temp / "body").exists() else "", (temp / "headers").read_text()

        result, _, headers = curl("/articles/fixture?x=1", tls=False)
        assert result.stdout == "301" and "Location: https://" + HOST + "/articles/fixture?x=1" in headers
        result, body, _ = curl("/.well-known/acme-challenge/fixture-token", tls=False)
        assert result.stdout == "200" and body == "LOCAL_ACME_CHALLENGE_ONLY"
        report["checks"].append("HTTP preserves path/query redirect and serves local webroot ACME challenge")
        result, body, _ = curl("/articles/fixture?x=1", headers={"X-Forwarded-Host": "attacker.invalid", "X-Forwarded-Proto": "http",
            "Forwarded": "host=attacker.invalid", "X-Geo-Custom-Site": "forged", "X-Geo-Custom-Host": "forged.invalid", "X-Forwarded-For": "203.0.113.90"})
        assert result.stdout == "200"
        backend = json.loads(body)
        assert backend["host"] == HOST and backend["forwardedHost"] == HOST and backend["proto"] == "https"
        assert backend["spoofedSite"] == backend["spoofedHost"] == backend["forwarded"] == ""
        assert backend["xff"] != "203.0.113.90" and backend["uri"] == "/articles/fixture?x=1"
        report["upstream"] = backend
        report["checks"].append("TLS explicit-CA request preserves customer Host/URI and rebuilds trusted forwarding headers")
        result, body, _ = curl(tls=False, hostname="unknown.brand.example")
        assert result.stdout == "404" and "UNEXPECTED_DEFAULT_SITE_SENTINEL" not in body
        result, _, _ = curl(hostname="unknown.brand.example", check=False)
        assert result.returncode != 0 and result.stdout.endswith("000")
        result, body, _ = curl(headers={"Host": "unknown.brand.example"})
        assert result.stdout in ["404", "421"] and "UNEXPECTED_DEFAULT_SITE_SENTINEL" not in body, "Known TLS SNI with unknown Host reached default content"
        report["checks"].append("Unknown HTTP Host/TLS SNI and known-SNI/foreign-Host domain fronting fail closed")
        report["status"] = "passed"
    finally:
        if container_started:
            run(["docker", "logs", name], check=False)
            run(["docker", "rm", "-f", name], check=False)
        if network_created:
            run(["docker", "network", "rm", network], check=False)
        report["templateSha256"] = {"customer": hashlib.sha256(customer.encode()).hexdigest(), "default": hashlib.sha256(default.encode()).hexdigest()}
        (EVIDENCE / "nginx-review.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        (EVIDENCE / "nginx-review-commands.json").write_text(json.dumps(commands, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps(report, indent=2, ensure_ascii=False))
