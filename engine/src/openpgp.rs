//! OpenPGP: klíče, podpis a šifrování. Nad daty, bez znalosti pošty.
use super::*;
use pgp::{composed::{ArmorOptions, CleartextSignedMessage, Deserializable, DetachedSignature, EncryptionCaps, KeyType, Message, MessageBuilder, PublicOrSecret, SecretKeyParamsBuilder, SignedKeyDetails, SignedPublicKey, SignedSecretKey, SubkeyParamsBuilder},
    crypto::{public_key::PublicKeyAlgorithm, ecc_curve::ECCCurve, hash::HashAlgorithm, sym::SymmetricKeyAlgorithm}, packet::{Signature, SignatureType}, ser::Serialize as _, types::{Fingerprint, KeyDetails, KeyId, KeyVersion, Password, PublicParams, SignatureBytes, Timestamp, VerifyingKey}};
use std::io::Read;

/// Rozbalená zpráva může být mnohem větší než přijatá.
const LIMIT: u64 = 60 << 20;
pub struct Info { pub address: String, pub name: String, pub mark: String, pub expires: Option<i64> }
pub struct Key { pub info: Info, pub public: Vec<u8>, pub secret: Option<Vec<u8>> }
#[derive(Debug, PartialEq, Clone)]
pub enum Check { Good(String), Bad, Unknown }

fn newest(l: &[Signature]) -> Option<&Signature> { l.iter().max_by_key(|s| s.created().map_or(0, |t| t.as_secs())) }
fn ends(from: u32, s: Option<&Signature>) -> Option<i64> { s.and_then(|s| s.key_expiration_time()).and_then(|d| d.as_secs()).filter(|d| *d > 0).map(|d| (from as i64 + d as i64) * 1000) }
fn alive(ends: Option<i64>) -> bool { ends.is_none_or(|e| e > now_ms()) }
fn info(k: &SignedPublicKey) -> Result<Info> {
    let d: &SignedKeyDetails = &k.details;
    let user = d.users.iter().filter_map(|u| u.id.as_str()).find(|u| u.contains('@')).context("Klíč nemá emailovou adresu")?;
    let (name, address) = match user.rsplit_once('<') { Some((n, a)) => (n.trim().trim_matches('"').to_string(), a.trim_end_matches(['>', ' ']).to_string()), None => (String::new(), user.trim().to_string()) };
    address.parse::<Address>().ok().context("Klíč nemá emailovou adresu")?;
    let own: Vec<Signature> = d.users.iter().flat_map(|u| u.signatures.iter()).chain(d.direct_signatures.iter()).filter(|s| s.issuer_key_id().iter().any(|i| **i == k.legacy_key_id()) || s.issuer_fingerprint().iter().any(|f| **f == k.fingerprint())).cloned().collect();
    Ok(Info { address: address.to_lowercase(), name, mark: k.fingerprint().to_string().to_uppercase(), expires: ends(k.created_at().as_secs(), newest(&own)) })
}

pub fn generate(name: &str, address: &str) -> Result<Vec<u8>> {
    let clean: String = name.chars().filter(|c| !"<>\r\n".contains(*c)).collect();
    let sub = SubkeyParamsBuilder::default().key_type(KeyType::ECDH(ECCCurve::Curve25519Legacy)).can_sign(false).can_encrypt(EncryptionCaps::All).can_authenticate(false).build()?;
    let k = SecretKeyParamsBuilder::default().key_type(KeyType::Ed25519Legacy).can_certify(true).can_sign(true).can_encrypt(EncryptionCaps::None)
        .primary_user_id(format!("{} <{address}>", clean.trim()).trim().into()).subkeys(vec![sub]).build()?.generate(&mut rand::rng())?;
    Ok(k.to_bytes()?)
}
/// Načte veřejné i soukromé klíče, z textu nebo binárně. Chybějící heslo k soukromému klíči hlásí jako `None`.
pub fn parse(data: &[u8], password: Option<&str>) -> Result<Option<Vec<Key>>> {
    let text = data.windows(11).any(|w| w == b"-----BEGIN ");
    let found: Vec<PublicOrSecret> = if text {
        // Soubor může mít víc klíčů, každý ve vlastním bloku.
        let s = String::from_utf8_lossy(data).into_owned();
        s.split("-----BEGIN ").skip(1).filter(|b| b.contains("KEY BLOCK")).map(|b| format!("-----BEGIN {b}")).collect::<Vec<_>>().iter()
            .flat_map(|b| PublicOrSecret::from_armor_many(b.as_bytes()).map(|l| l.0.filter_map(Result::ok).collect::<Vec<_>>()).unwrap_or_default()).collect()
    } else { PublicOrSecret::from_bytes_many(data)?.filter_map(Result::ok).collect() };
    let mut out = vec![];
    for k in found {
        match k {
            PublicOrSecret::Public(k) => { if k.verify_bindings().is_err() || !k.details.revocation_signatures.is_empty() { continue } out.push(Key { info: info(&k)?, public: k.to_bytes()?, secret: None }) }
            PublicOrSecret::Secret(mut k) => {
                k.verify_bindings().map_err(|_| anyhow!("Klíč je poškozený"))?;
                let locked = k.primary_key.secret_params().is_encrypted() || k.secret_subkeys.iter().any(|s| s.key.secret_params().is_encrypted());
                if locked {
                    let Some(p) = password else { return Ok(None) };
                    let p = Password::from(p);
                    let mut open = || -> pgp::errors::Result<()> {
                        if k.primary_key.secret_params().is_encrypted() { k.primary_key.remove_password(&p)?; }
                        for s in &mut k.secret_subkeys { if s.key.secret_params().is_encrypted() { s.key.remove_password(&p)?; } }
                        Ok(())
                    };
                    open().map_err(|_| anyhow!("Heslo ke klíči nesedí"))?;
                }
                let public = k.to_public_key();
                out.push(Key { info: info(&public)?, public: public.to_bytes()?, secret: Some(k.to_bytes()?) })
            }
        }
    }
    Ok(Some(out))
}
pub fn armor(public: &[u8]) -> Result<String> { Ok(SignedPublicKey::from_bytes(public)?.to_armored_string(ArmorOptions::default())?) }
/// Záloha soukromého klíče chráněná heslem.
pub fn backup(secret: &[u8], password: &str) -> Result<String> {
    let mut k = SignedSecretKey::from_bytes(secret)?;
    let p = Password::from(password);
    k.primary_key.set_password(&mut rand::rng(), &p)?;
    for s in &mut k.secret_subkeys { s.key.set_password(&mut rand::rng(), &p)?; }
    Ok(k.to_armored_string(ArmorOptions::default())?)
}

fn signer(k: &SignedSecretKey) -> &dyn pgp::types::SigningKey {
    let sub = k.secret_subkeys.iter().filter(|s| newest(&s.signatures).is_some_and(|g| g.typ() == Some(SignatureType::SubkeyBinding) && g.key_flags().sign() && alive(ends(s.key.created_at().as_secs(), Some(g))))).max_by_key(|s| s.key.created_at().as_secs());
    match sub { Some(s) => &s.key, None => &k.primary_key }
}
pub fn sign(secret: &[u8], data: &[u8]) -> Result<String> {
    let k = SignedSecretKey::from_bytes(secret)?;
    Ok(DetachedSignature::sign_binary_data(&mut rand::rng(), &Box::new(signer(&k)), &Password::empty(), HashAlgorithm::Sha256, data)?.to_armored_string(ArmorOptions::default())?)
}
pub fn encrypt(to: &[Vec<u8>], secret: Option<&[u8]>, data: &[u8]) -> Result<String> {
    let mut rng = rand::rng();
    let keys = to.iter().map(|k| SignedPublicKey::from_bytes(&k[..])).collect::<pgp::errors::Result<Vec<_>>>()?;
    let own = secret.map(SignedSecretKey::from_bytes).transpose()?;
    let mut b = MessageBuilder::from_bytes("", data.to_vec()).seipd_v1(&mut rng, SymmetricKeyAlgorithm::AES256);
    if let Some(k) = &own { b.sign(signer(k), Password::empty(), HashAlgorithm::Sha256); }
    for k in &keys {
        let who = info(k)?;
        if !alive(who.expires) { bail!("Klíč pro {} už neplatí", who.address) }
        let sub = k.public_subkeys.iter().filter(|s| s.key.algorithm().can_encrypt() && newest(&s.signatures).is_some_and(|g| g.typ() == Some(SignatureType::SubkeyBinding) && (g.key_flags().encrypt_comms() || g.key_flags().encrypt_storage()) && alive(ends(s.key.created_at().as_secs(), Some(g))))).max_by_key(|s| s.key.created_at().as_secs());
        match sub {
            Some(s) => { b.encrypt_to_key(&mut rng, &s.key)?; }
            None if k.primary_key.algorithm().can_encrypt() => { b.encrypt_to_key(&mut rng, &k.primary_key)?; }
            None => bail!("Klíč pro {} neumí šifrovat", who.address),
        }
    }
    Ok(b.to_armored_string(&mut rng, ArmorOptions::default())?)
}

/// Knihovna chce u ověření konkrétní typ, ne odkaz na rozhraní.
#[derive(Debug)]
struct Any<'a>(&'a dyn VerifyingKey);
impl KeyDetails for Any<'_> {
    fn version(&self) -> KeyVersion { self.0.version() }
    fn legacy_key_id(&self) -> KeyId { self.0.legacy_key_id() }
    fn fingerprint(&self) -> Fingerprint { self.0.fingerprint() }
    fn algorithm(&self) -> PublicKeyAlgorithm { self.0.algorithm() }
    fn created_at(&self) -> Timestamp { self.0.created_at() }
    fn legacy_v3_expiration_days(&self) -> Option<u16> { self.0.legacy_v3_expiration_days() }
    fn public_params(&self) -> &PublicParams { self.0.public_params() }
}
impl VerifyingKey for Any<'_> { fn verify(&self, hash: HashAlgorithm, data: &[u8], sig: &SignatureBytes) -> pgp::errors::Result<()> { self.0.verify(hash, data, sig) } }

/// Části klíče, které smějí podepisovat.
fn verifiers(k: &SignedPublicKey) -> Vec<&dyn VerifyingKey> {
    let mut l: Vec<&dyn VerifyingKey> = vec![&k.primary_key];
    l.extend(k.public_subkeys.iter().filter(|s| newest(&s.signatures).is_some_and(|g| g.typ() == Some(SignatureType::SubkeyBinding) && g.key_flags().sign())).map(|s| &s.key as &dyn VerifyingKey));
    l
}
/// Zkusí známé klíče. Podpis od klíče, který máme, ale nesedí, je špatný; jinak je podepsaný neznámým klíčem.
fn judge(known: &[Vec<u8>], sig: Option<&Signature>, test: impl Fn(&dyn VerifyingKey) -> bool) -> Check {
    for k in known.iter().filter_map(|k| SignedPublicKey::from_bytes(&k[..]).ok()) {
        for v in verifiers(&k) {
            if test(v) { return Check::Good(k.fingerprint().to_string().to_uppercase()) }
            if sig.is_some_and(|s| s.issuer_key_id().iter().any(|i| **i == v.legacy_key_id()) || s.issuer_fingerprint().iter().any(|f| **f == v.fingerprint())) { return Check::Bad }
        }
    }
    Check::Unknown
}
pub fn verify(known: &[Vec<u8>], data: &[u8], sig: &[u8]) -> Result<Check> {
    let s = DetachedSignature::from_reader_single(sig)?.0;
    Ok(judge(known, Some(&s.signature), |k| s.signature.verify(&Any(k), data).is_ok()))
}
/// Dešifruje zprávu a ověří podpis uvnitř.
pub fn decrypt(secrets: &[Vec<u8>], known: &[Vec<u8>], data: &[u8]) -> Result<(Vec<u8>, Option<Check>)> {
    let own = secrets.iter().map(|k| SignedSecretKey::from_bytes(&k[..])).collect::<pgp::errors::Result<Vec<_>>>()?;
    let empty = Password::empty();
    let ring = pgp::composed::TheRing { secret_keys: own.iter().collect(), key_passwords: vec![&empty], ..Default::default() };
    let m = Message::from_reader(data)?.0;
    let (mut m, _) = m.decrypt_the_ring(ring, true).map_err(|e| if matches!(e, pgp::errors::Error::MissingKey) { anyhow!("Zpráva je zašifrovaná pro jiný klíč") } else { anyhow!("Zprávu nejde dešifrovat: {e}") })?;
    while m.is_compressed() { m = m.decompress()?; }
    let mut out = vec![];
    (&mut m).take(LIMIT + 1).read_to_end(&mut out).map_err(|e| anyhow!("Zprávu nejde dešifrovat: {e}"))?;
    if out.len() as u64 > LIMIT { bail!("Zpráva je příliš velká") }
    let check = m.is_signed().then(|| judge(known, None, |k| m.verify(k).is_ok()));
    Ok((out, check))
}
/// Podpis přímo v textu zprávy.
pub fn cleartext(known: &[Vec<u8>], text: &str) -> Result<(String, Check)> {
    let (m, _) = CleartextSignedMessage::from_string(text)?;
    let check = judge(known, m.signatures().first(), |k| m.verify(&Any(k)).is_ok());
    Ok((m.signed_text(), check))
}
