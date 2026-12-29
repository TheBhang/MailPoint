//! S/MIME: certifikáty, podpis a šifrování. Nad daty, bez znalosti pošty.
use super::*;
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use cms::{builder::{ContentEncryptionAlgorithm, EnvelopedDataBuilder, KeyEncryptionInfo, KeyTransRecipientInfoBuilder, SignedDataBuilder, SignerInfoBuilder, create_signing_time_attribute}, cert::{CertificateChoices, IssuerAndSerialNumber}, content_info::ContentInfo,
    enveloped_data::{EnvelopedData, RecipientIdentifier, RecipientInfo}, signed_data::{EncapsulatedContentInfo, SignedData, SignerIdentifier}};
use rand08::rngs::OsRng;
use rsa::{pkcs1v15::SigningKey, pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePublicKey}, Pkcs1v15Encrypt, RsaPrivateKey, RsaPublicKey};
use sha2::{Digest, Sha256, Sha384, Sha512};
use x509_cert::{der::{asn1::{Any, ObjectIdentifier, OctetString}, Decode, DecodePem, Encode}, ext::pkix::{name::GeneralName, KeyUsage, KeyUsages, SubjectAltName, SubjectKeyIdentifier}, spki::AlgorithmIdentifierOwned, Certificate};

const DATA: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.7.1");
const SIGNED: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.7.2");
const ENVELOPED: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.7.3");
const DIGEST_ATTR: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.4");
const TYPE_ATTR: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.3");
const TIME_ATTR: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.5");
const EMAIL: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.1");
const SHA256: ObjectIdentifier = ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.2.1");

pub struct Info { pub addresses: Vec<String>, pub name: String, pub issuer: String, pub mark: String, pub from: i64, pub expires: i64 }
/// Vlastní certifikát s klíčem; `chain` jsou i certifikáty vydavatele.
#[derive(Serialize, Deserialize)]
pub struct Own { key: String, chain: Vec<String> }

fn field(name: &x509_cert::name::Name, short: &str) -> Option<String> {
    name.to_string().split(',').find_map(|p| p.trim().strip_prefix(short).map(|v| v.replace('\\', "").trim().to_string())).filter(|v| !v.is_empty())
}
pub fn info(der: &[u8]) -> Result<Info> {
    let c = Certificate::from_der(der).map_err(|_| anyhow!("Certifikát nejde přečíst"))?;
    let t = &c.tbs_certificate;
    let mut addresses: Vec<String> = t.get::<SubjectAltName>().ok().flatten().map(|(_, s)| s.0.iter().filter_map(|n| if let GeneralName::Rfc822Name(a) = n { Some(a.to_string().to_lowercase()) } else { None }).collect()).unwrap_or_default();
    if addresses.is_empty() {
        addresses = t.subject.0.iter().flat_map(|r| r.0.iter()).filter(|a| a.oid == EMAIL).filter_map(|a| std::str::from_utf8(a.value.value()).ok().map(str::to_lowercase)).collect();
    }
    addresses.retain(|a| a.parse::<Address>().is_ok());
    addresses.dedup();
    let mark = Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect();
    let time = |x: &x509_cert::time::Time| x.to_unix_duration().as_millis() as i64;
    Ok(Info { addresses, name: field(&t.subject, "CN=").unwrap_or_default(), issuer: field(&t.issuer, "O=").or(field(&t.issuer, "CN=")).unwrap_or_default(), mark, from: time(&t.validity.not_before), expires: time(&t.validity.not_after) })
}
/// Smí certifikát sloužit k zadanému účelu? Bez omezení smí.
fn allows(c: &Certificate, want: &[KeyUsages]) -> bool {
    c.tbs_certificate.get::<KeyUsage>().ok().flatten().is_none_or(|(_, u)| want.iter().any(|w| u.0.contains(*w)))
}
pub fn certificate(data: &[u8]) -> Result<Vec<u8>> {
    let c = if data.windows(11).any(|w| w == b"-----BEGIN ") {
        let text = String::from_utf8_lossy(data);
        let start = text.find("-----BEGIN CERTIFICATE").context("Certifikát nejde přečíst")?;
        Certificate::from_pem(text[start..].split_inclusive("-----END CERTIFICATE-----").next().unwrap_or("").as_bytes())
    } else { Certificate::from_der(data) }.map_err(|_| anyhow!("Certifikát nejde přečíst"))?;
    Ok(c.to_der()?)
}
/// Certifikát s klíčem ze souboru .p12 nebo .pfx.
pub fn p12(data: &[u8], password: &str) -> Result<(Vec<u8>, Own)> {
    use p12_keystore::{KeyStore, Pkcs12ImportPolicy};
    let s = KeyStore::from_pkcs12(data, password, Pkcs12ImportPolicy::Relaxed).map_err(|_| anyhow!("Soubor nejde otevřít, zkontroluj heslo"))?;
    let (_, chain) = s.private_key_chain().context("V souboru není soukromý klíč")?;
    let key = RsaPrivateKey::from_pkcs8_der(chain.key().as_der()).map_err(|_| anyhow!("Podporované jsou jen certifikáty s klíčem RSA"))?;
    let public = key.to_public_key().to_public_key_der()?;
    let mut certs: Vec<Vec<u8>> = chain.certs().iter().map(|c| c.as_der().to_vec()).collect();
    let i = certs.iter().position(|c| Certificate::from_der(c).ok().and_then(|c| c.tbs_certificate.subject_public_key_info.to_der().ok()).is_some_and(|k| k == public.as_bytes())).context("V souboru chybí certifikát ke klíči")?;
    let own = certs.remove(i);
    certs.insert(0, own.clone());
    Ok((own, Own { key: B64.encode(chain.key().as_der()), chain: certs.iter().map(|c| B64.encode(c)).collect() }))
}
impl Own {
    fn key(&self) -> Result<RsaPrivateKey> { RsaPrivateKey::from_pkcs8_der(&B64.decode(&self.key)?).map_err(|_| anyhow!("Klíč je poškozený")) }
    fn certs(&self) -> Result<Vec<Certificate>> { self.chain.iter().map(|c| Ok(Certificate::from_der(&B64.decode(c)?)?)).collect() }
}
fn number(c: &Certificate) -> IssuerAndSerialNumber { IssuerAndSerialNumber { issuer: c.tbs_certificate.issuer.clone(), serial_number: c.tbs_certificate.serial_number.clone() } }

/// Oddělený podpis (.p7s).
pub fn sign(own: &Own, data: &[u8]) -> Result<Vec<u8>> {
    let certs = own.certs()?;
    let key = SigningKey::<Sha256>::new(own.key()?);
    let sha = AlgorithmIdentifierOwned { oid: SHA256, parameters: None };
    let content = EncapsulatedContentInfo { econtent_type: DATA, econtent: None };
    let e = |e: cms::builder::Error| anyhow!("Podpis se nepovedl: {e}");
    let hash = Sha256::digest(data);
    let mut info = SignerInfoBuilder::new(&key, SignerIdentifier::IssuerAndSerialNumber(number(&certs[0])), sha.clone(), &content, Some(&hash)).map_err(e)?;
    info.add_signed_attribute(create_signing_time_attribute().map_err(e)?).map_err(e)?;
    let mut b = SignedDataBuilder::new(&content);
    b.add_digest_algorithm(sha).map_err(e)?;
    for c in certs { b.add_certificate(CertificateChoices::Certificate(c)).map_err(e)?; }
    Ok(b.add_signer_info::<SigningKey<Sha256>, rsa::pkcs1v15::Signature>(info).map_err(e)?.build().map_err(e)?.to_der()?)
}
pub fn encrypt(to: &[Vec<u8>], data: &[u8]) -> Result<Vec<u8>> {
    let e = |e: cms::builder::Error| anyhow!("Šifrování selhalo: {e}");
    let mut rngs: Vec<OsRng> = to.iter().map(|_| OsRng).collect();
    let mut b = EnvelopedDataBuilder::new(None, data, ContentEncryptionAlgorithm::Aes256Cbc, None).map_err(e)?;
    for (der, rng) in to.iter().zip(&mut rngs) {
        let (c, i) = (Certificate::from_der(der)?, info(der)?);
        let who = i.addresses.first().cloned().unwrap_or(i.name);
        if i.expires < now_ms() { bail!("Klíč pro {who} už neplatí") }
        let key = c.tbs_certificate.subject_public_key_info.to_der().ok().and_then(|k| RsaPublicKey::from_public_key_der(&k).ok()).filter(|_| allows(&c, &[KeyUsages::KeyEncipherment])).with_context(|| format!("Klíč pro {who} neumí šifrovat"))?;
        b.add_recipient_info(KeyTransRecipientInfoBuilder::new(RecipientIdentifier::IssuerAndSerialNumber(number(&c)), KeyEncryptionInfo::Rsa(key), rng).map_err(e)?).map_err(e)?;
    }
    let d = b.build_with_rng(&mut OsRng).map_err(e)?;
    Ok(ContentInfo { content_type: ENVELOPED, content: Any::encode_from(&d)? }.to_der()?)
}

/// Programy často ukládají obsah po částech (BER). Knihovna čte jen přesný tvar (DER), proto se převede.
fn der(input: &[u8]) -> Result<Vec<u8>> {
    let (out, rest) = node(input, 0)?;
    if rest.iter().any(|b| *b != 0) && !rest.iter().all(|b| b.is_ascii_whitespace()) { bail!("Zprávu nejde přečíst") }
    Ok(out)
}
fn wrap(tag: &[u8], body: &[u8]) -> Vec<u8> {
    let mut o = tag.to_vec();
    let n = body.len();
    if n < 128 { o.push(n as u8) } else { let b: Vec<u8> = n.to_be_bytes().into_iter().skip_while(|x| *x == 0).collect(); o.push(0x80 | b.len() as u8); o.extend(b); }
    o.extend_from_slice(body);
    o
}
fn node(d: &[u8], depth: usize) -> Result<(Vec<u8>, &[u8])> {
    let bad = || anyhow!("Zprávu nejde přečíst");
    if depth > 40 { return Err(bad()) }
    let mut t = 1;
    if d.first().ok_or_else(bad)? & 0x1f == 0x1f { while d.get(t).ok_or_else(bad)? & 0x80 != 0 { t += 1 } t += 1; }
    let first = *d.get(t).ok_or_else(bad)? as usize;
    let (tag, built) = (&d[..t], d[0] & 0x20 != 0);
    let mut at = t + 1;
    let len = match first {
        0x80 => None,
        n if n < 0x80 => Some(n),
        n => { let k = n & 0x7f; if k > 4 { return Err(bad()) } let v = d.get(at..at + k).ok_or_else(bad)?.iter().fold(0, |a, b| a << 8 | *b as usize); at += k; Some(v) }
    };
    let end = match len { Some(n) => at.checked_add(n).filter(|e| *e <= d.len()).ok_or_else(bad)?, None => d.len() };
    if !built { return if len.is_some() { Ok((wrap(tag, &d[at..end]), &d[end..])) } else { Err(bad()) } }
    let (mut rest, mut kids) = (&d[at..end], vec![]);
    let after = loop {
        if len.is_none() && rest.starts_with(&[0, 0]) { break &rest[2..] }
        if rest.is_empty() { if len.is_none() { return Err(bad()) } break &d[end..] }
        let (k, r) = node(rest, depth + 1)?;
        kids.push(k); rest = r;
    };
    // Šifrovaný obsah rozdělený na kusy: [0] uvnitř dvojice s typem a algoritmem.
    if d[0] == 0x30 && kids.len() == 3 && kids[0] == DATA.to_der()? && kids[1][0] == 0x30 && kids[2][0] == 0xa0 { let b = pieces(inside(&kids[2])?)?; kids[2] = wrap(&[0x80], &b); }
    if d[0] == 0x24 { return Ok((wrap(&[0x04], &pieces(&kids.concat())?), after)) }
    Ok((wrap(tag, &kids.concat()), after))
}
fn inside(d: &[u8]) -> Result<&[u8]> { let n = d[1] as usize; Ok(&d[if n < 0x80 { 2 } else { 2 + (n & 0x7f) }..]) }
fn pieces(mut d: &[u8]) -> Result<Vec<u8>> {
    let mut out = vec![];
    while !d.is_empty() { let (k, r) = node(d, 0)?; if k[0] != 0x04 { bail!("Zprávu nejde přečíst") } out.extend_from_slice(inside(&k)?); d = r; }
    Ok(out)
}
fn open<'a, T: Decode<'a>>(bytes: &'a [u8]) -> Result<T> { T::from_der(bytes).map_err(|_| anyhow!("Zprávu nejde přečíst")) }

/// Je to zašifrovaná zpráva, nebo podepsaná s obsahem uvnitř?
pub fn is_enveloped(data: &[u8]) -> Result<bool> { let d = der(data)?; Ok(open::<ContentInfo>(&d)?.content_type == ENVELOPED) }
pub fn decrypt(own: &[Own], data: &[u8]) -> Result<Vec<u8>> {
    let d = der(data)?;
    let c: ContentInfo = open(&d)?;
    if c.content_type != ENVELOPED { bail!("Tenhle druh šifrování MailPoint neumí") }
    let inner = c.content.to_der()?;
    let e: EnvelopedData = open(&inner)?;
    let secret = own.iter().find_map(|o| {
        let (cert, key) = (o.certs().ok()?.into_iter().next()?, o.key().ok()?);
        let ski = cert.tbs_certificate.get::<SubjectKeyIdentifier>().ok().flatten().map(|x| x.1);
        e.recip_infos.0.iter().find_map(|r| {
            let RecipientInfo::Ktri(k) = r else { return None };
            let mine = match &k.rid { RecipientIdentifier::IssuerAndSerialNumber(n) => *n == number(&cert), RecipientIdentifier::SubjectKeyIdentifier(s) => ski.as_ref() == Some(s) };
            if !mine { return None }
            match k.key_enc_alg.oid.to_string().as_str() {
                "1.2.840.113549.1.1.1" => key.decrypt_blinded(&mut OsRng, Pkcs1v15Encrypt, k.enc_key.as_bytes()).ok(),
                "1.2.840.113549.1.1.7" => key.decrypt_blinded(&mut OsRng, rsa::Oaep::new::<sha1::Sha1>(), k.enc_key.as_bytes()).or_else(|_| key.decrypt_blinded(&mut OsRng, rsa::Oaep::new::<Sha256>(), k.enc_key.as_bytes())).ok(),
                _ => None,
            }
        })
    }).context("Zpráva je zašifrovaná pro jiný klíč")?;
    let x = &e.encrypted_content;
    let iv: OctetString = x.content_enc_alg.parameters.as_ref().and_then(|p| p.decode_as().ok()).context("Tenhle druh šifrování MailPoint neumí")?;
    let (k, iv, body) = (&secret[..], iv.as_bytes(), x.encrypted_content.as_ref().context("Zprávu nejde přečíst")?.as_bytes());
    macro_rules! cbc { ($c:ty) => { cbc::Decryptor::<$c>::new_from_slices(k, iv).ok().and_then(|c| c.decrypt_padded_vec_mut::<Pkcs7>(body).ok()) } }
    match x.content_enc_alg.oid.to_string().as_str() {
        "2.16.840.1.101.3.4.1.2" => cbc!(aes::Aes128), "2.16.840.1.101.3.4.1.22" => cbc!(aes::Aes192), "2.16.840.1.101.3.4.1.42" => cbc!(aes::Aes256),
        "1.2.840.113549.3.7" => cbc!(des::TdesEde3), _ => bail!("Tenhle druh šifrování MailPoint neumí"),
    }.context("Zprávu nejde dešifrovat")
}

pub struct Signed { pub good: bool, pub cert: Option<Vec<u8>>, pub content: Option<Vec<u8>> }
/// Ověří podpis. `data` je podepsaný obsah, když není uvnitř. Vydavatele certifikátu neověřuje.
pub fn verify(data: Option<&[u8]>, sig: &[u8]) -> Result<Signed> {
    let d = der(sig)?;
    let c: ContentInfo = open(&d)?;
    if c.content_type != SIGNED { bail!("Zprávu nejde přečíst") }
    let inner = c.content.to_der()?;
    let s: SignedData = open(&inner)?;
    let content = match s.encap_content_info.econtent.as_ref() { Some(x) => Some(x.decode_as::<OctetString>().map(|o| o.into_bytes()).map_err(|_| anyhow!("Zprávu nejde přečíst"))?), None => None };
    let body = data.or(content.as_deref()).context("Zprávu nejde přečíst")?;
    let certs: Vec<&Certificate> = s.certificates.iter().flat_map(|c| c.0.iter()).filter_map(|c| if let CertificateChoices::Certificate(c) = c { Some(c) } else { None }).collect();
    let (mut good, mut found) = (!s.signer_infos.0.is_empty(), None);
    for i in s.signer_infos.0.iter() {
        let cert = certs.iter().find(|c| match &i.sid { SignerIdentifier::IssuerAndSerialNumber(n) => *n == number(c), SignerIdentifier::SubjectKeyIdentifier(k) => c.tbs_certificate.get::<SubjectKeyIdentifier>().ok().flatten().is_some_and(|x| x.1 == *k) });
        let Some(cert) = cert else { good = false; continue };
        found.get_or_insert(cert.to_der()?);
        good &= one(i, cert, body, s.encap_content_info.econtent_type).unwrap_or(false);
    }
    Ok(Signed { good, cert: found, content })
}
fn one(i: &cms::signed_data::SignerInfo, cert: &Certificate, body: &[u8], kind: ObjectIdentifier) -> Option<bool> {
    let digest = i.digest_alg.oid.to_string();
    let hash = |d: &[u8]| -> Option<Vec<u8>> { Some(match digest.as_str() { "2.16.840.1.101.3.4.2.1" => Sha256::digest(d).to_vec(), "2.16.840.1.101.3.4.2.2" => Sha384::digest(d).to_vec(), "2.16.840.1.101.3.4.2.3" => Sha512::digest(d).to_vec(), _ => return None }) };
    hash(b"")?;
    let mut when = now_ms();
    let signed = match &i.signed_attrs {
        Some(a) => {
            let one = |oid| { let mut l = a.iter().filter(|x| x.oid == oid); let v = l.next()?; if l.next().is_some() || v.values.len() != 1 { return None } v.values.get(0) };
            if one(DIGEST_ATTR)?.decode_as::<OctetString>().ok()?.as_bytes() != hash(body)? { return Some(false) }
            if one(TYPE_ATTR)?.decode_as::<ObjectIdentifier>().ok()? != kind { return Some(false) }
            if let Some(t) = one(TIME_ATTR).and_then(|t| t.to_der().ok().and_then(|d| x509_cert::time::Time::from_der(&d).ok())) { when = t.to_unix_duration().as_millis() as i64; }
            a.to_der().ok()?
        }
        None => body.to_vec(),
    };
    let k = &cert.tbs_certificate.subject_public_key_info;
    let v = info(&cert.to_der().ok()?).ok()?;
    if when < v.from || when > v.expires || !allows(cert, &[KeyUsages::DigitalSignature, KeyUsages::NonRepudiation]) { return Some(false) }
    use ring::signature as r;
    let curve = k.algorithm.parameters.as_ref().and_then(|p| p.decode_as::<ObjectIdentifier>().ok()).map(|o| o.to_string());
    let alg: &dyn r::VerificationAlgorithm = match (i.signature_algorithm.oid.to_string().as_str(), digest.rsplit('.').next().unwrap_or(""), curve.as_deref()) {
        ("1.2.840.113549.1.1.1" | "1.2.840.113549.1.1.11", "1", _) => &r::RSA_PKCS1_2048_8192_SHA256,
        ("1.2.840.113549.1.1.1" | "1.2.840.113549.1.1.12", "2", _) => &r::RSA_PKCS1_2048_8192_SHA384,
        ("1.2.840.113549.1.1.1" | "1.2.840.113549.1.1.13", "3", _) => &r::RSA_PKCS1_2048_8192_SHA512,
        ("1.2.840.113549.1.1.10", "1", _) => &r::RSA_PSS_2048_8192_SHA256,
        ("1.2.840.113549.1.1.10", "2", _) => &r::RSA_PSS_2048_8192_SHA384,
        ("1.2.840.113549.1.1.10", "3", _) => &r::RSA_PSS_2048_8192_SHA512,
        ("1.2.840.10045.4.3.2", "1", Some("1.2.840.10045.3.1.7")) => &r::ECDSA_P256_SHA256_ASN1,
        ("1.2.840.10045.4.3.3", "2", Some("1.2.840.10045.3.1.7")) => &r::ECDSA_P256_SHA384_ASN1,
        ("1.2.840.10045.4.3.2", "1", Some("1.3.132.0.34")) => &r::ECDSA_P384_SHA256_ASN1,
        ("1.2.840.10045.4.3.3", "2", Some("1.3.132.0.34")) => &r::ECDSA_P384_SHA384_ASN1,
        _ => return None,
    };
    Some(r::UnparsedPublicKey::new(alg, k.subject_public_key.raw_bytes()).verify(&signed, i.signature.as_bytes()).is_ok())
}
