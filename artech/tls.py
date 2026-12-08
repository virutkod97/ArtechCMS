"""
HTTPS for ArtechCMS.

Files (under data/ssl/):
  ca.crt / ca.key        - a private "ArtechCMS Local CA". Import ca.crt into
                           "Trusted Root Certification Authorities" (or push it by GPO)
                           and browsers stop warning.
  server.crt / server.key- the web server certificate, signed by that CA.

Behaviour:
  - Missing files are generated on first start.
  - The server cert is re-issued automatically (same CA, so trust is kept) when it is
    about to expire or when this machine's hostname / IP addresses are no longer in it.
  - To use a certificate from your own CA (e.g. AD CS): put it in server.crt / server.key
    and create an empty file data/ssl/custom - ArtechCMS will then never touch them.
"""
import datetime
import importlib
import ipaddress
import os
import socket
import subprocess
import sys

SERVER_DAYS = 825        # browsers accept up to 825 days for privately-trusted certs
CA_DAYS = 3650
RENEW_BEFORE = 30        # days


def _crypto(log):
    """Import cryptography; install it into this interpreter once if missing."""
    try:
        return importlib.import_module("cryptography")
    except ImportError:
        pass
    log("[https] thieu thu vien 'cryptography' -> dang cai (pip)...")
    try:
        subprocess.run([sys.executable, "-m", "pip", "install", "cryptography"],
                       check=True, timeout=600, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        importlib.invalidate_caches()
        return importlib.import_module("cryptography")
    except Exception as e:
        log("[https] khong cai duoc cryptography: %s" % e)
        return None


def local_names():
    """(dns_names, ip_list) this server is reachable by."""
    host = socket.gethostname()
    names = {host, "localhost"}
    try:
        fq = socket.getfqdn()
        if fq and fq != host:
            names.add(fq)
    except Exception:
        pass
    ips = {"127.0.0.1"}
    try:
        for info in socket.getaddrinfo(host, None, socket.AF_INET):
            ips.add(info[4][0])
    except Exception:
        pass
    try:                                    # primary outbound interface
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1)); ips.add(s.getsockname()[0]); s.close()
    except Exception:
        pass
    ips = {i for i in ips if not i.startswith("169.254.")}
    return sorted(names), sorted(ips)


def _write(path, data, private=False):
    with open(path, "wb") as f:
        f.write(data)
    if private:
        try: os.chmod(path, 0o600)
        except Exception: pass


def _make_ca(x509, rsa, hashes, ser, NameOID, ca_crt, ca_key):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "ArtechCMS Local CA (%s)" % socket.gethostname()),
                      x509.NameAttribute(NameOID.ORGANIZATION_NAME, "ArtechCMS")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=CA_DAYS))
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
            .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True,
                                         content_commitment=False, key_encipherment=False, data_encipherment=False,
                                         key_agreement=False, encipher_only=False, decipher_only=False), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .sign(key, hashes.SHA256()))
    _write(ca_key, key.private_bytes(ser.Encoding.PEM, ser.PrivateFormat.TraditionalOpenSSL, ser.NoEncryption()), True)
    _write(ca_crt, cert.public_bytes(ser.Encoding.PEM))
    return cert, key


def _make_server(x509, rsa, hashes, ser, NameOID, ExtendedKeyUsageOID, ca_cert, ca_key, crt, key_path, names, ips):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.datetime.now(datetime.timezone.utc)
    san = [x509.DNSName(n) for n in names] + [x509.IPAddress(ipaddress.ip_address(i)) for i in ips]
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, names[0] if names else "ArtechCMS")]))
            .issuer_name(ca_cert.subject).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=SERVER_DAYS))
            .add_extension(x509.SubjectAlternativeName(san), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.KeyUsage(digital_signature=True, key_encipherment=True, content_commitment=False,
                                         data_encipherment=False, key_agreement=False, key_cert_sign=False,
                                         crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256()))
    _write(key_path, key.private_bytes(ser.Encoding.PEM, ser.PrivateFormat.TraditionalOpenSSL, ser.NoEncryption()), True)
    _write(crt, cert.public_bytes(ser.Encoding.PEM))


def _needs_reissue(x509, crt, names, ips):
    try:
        cert = x509.load_pem_x509_certificate(open(crt, "rb").read())
    except Exception:
        return "khong doc duoc"
    end = getattr(cert, "not_valid_after_utc", None) or cert.not_valid_after.replace(tzinfo=datetime.timezone.utc)
    if end - datetime.datetime.now(datetime.timezone.utc) < datetime.timedelta(days=RENEW_BEFORE):
        return "sap het han"
    try:
        san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        have_dns = set(san.get_values_for_type(x509.DNSName))
        have_ip = {str(i) for i in san.get_values_for_type(x509.IPAddress)}
    except Exception:
        return "thieu SAN"
    if not set(names) <= have_dns or not set(ips) <= have_ip:
        return "doi ten may/IP"
    return None


def ensure(data_dir, log=lambda *a: None):
    """Return (cert_path, key_path) ready for HTTPS, or None if HTTPS can't be set up."""
    d = os.path.join(data_dir, "ssl")
    os.makedirs(d, exist_ok=True)
    crt, key = os.path.join(d, "server.crt"), os.path.join(d, "server.key")
    if os.path.exists(os.path.join(d, "custom")):
        if os.path.exists(crt) and os.path.exists(key):
            log("[https] dung chung chi rieng (data/ssl/custom)")
            return crt, key
        log("[https] co file 'custom' nhung thieu server.crt/server.key")
        return None
    if _crypto(log) is None:
        return (crt, key) if os.path.exists(crt) and os.path.exists(key) else None

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization as ser
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

    ca_crt, ca_key = os.path.join(d, "ca.crt"), os.path.join(d, "ca.key")
    names, ips = local_names()
    try:
        if os.path.exists(ca_crt) and os.path.exists(ca_key):
            ca_cert = x509.load_pem_x509_certificate(open(ca_crt, "rb").read())
            ca_k = ser.load_pem_private_key(open(ca_key, "rb").read(), password=None)
        else:
            ca_cert, ca_k = _make_ca(x509, rsa, hashes, ser, NameOID, ca_crt, ca_key)
            log("[https] da tao CA noi bo: data/ssl/ca.crt")
        why = None if not (os.path.exists(crt) and os.path.exists(key)) else _needs_reissue(x509, crt, names, ips)
        if not os.path.exists(crt) or not os.path.exists(key) or why:
            _make_server(x509, rsa, hashes, ser, NameOID, ExtendedKeyUsageOID, ca_cert, ca_k, crt, key, names, ips)
            log("[https] cap chung chi may chu%s: %s | %s" % ((" (" + why + ")") if why else "", ", ".join(names), ", ".join(ips)))
        return crt, key
    except Exception as e:
        log("[https] loi tao chung chi: %s" % e)
        return (crt, key) if os.path.exists(crt) and os.path.exists(key) else None


def ca_path(data_dir):
    p = os.path.join(data_dir, "ssl", "ca.crt")
    return p if os.path.exists(p) else None
