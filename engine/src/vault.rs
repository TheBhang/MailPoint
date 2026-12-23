//! Úložiště hesel. V zařízení klíčenka systému, na serveru šifrovaný soubor.
use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chacha20poly1305::{aead::{Aead, KeyInit}, ChaCha20Poly1305, Key, Nonce};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::Mutex};

pub trait Vault: Send + Sync {
    fn get(&self, key: &str) -> Result<String>;
    fn set(&self, key: &str, secret: &str) -> Result<()>;
    fn delete(&self, key: &str) -> Result<()>;
}

#[derive(Debug)]
pub struct Missing;
impl std::fmt::Display for Missing { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("Heslo není v klíčence. Zadej ho znovu v nastavení účtu.") } }
impl std::error::Error for Missing {}

/// Každé heslo čte z úložiště jen jednou za spuštění. I odmítnutí platí do dalšího spuštění, jinak by se systém ptal při každé kontrole pošty.
pub struct Remember<V> { inner: V, seen: Mutex<HashMap<String, Option<String>>> }
impl<V: Vault> Remember<V> { pub fn new(inner: V) -> Self { Remember { inner, seen: Default::default() } } }
impl<V: Vault> Vault for Remember<V> {
    fn get(&self, key: &str) -> Result<String> {
        // Zámek drží i během dotazu, aby se neotevřelo víc oken najednou.
        let mut seen = self.seen.lock().unwrap();
        if !seen.contains_key(key) {
            let v = match self.inner.get(key) { Err(e) if e.is::<Missing>() => return Err(e), r => r.ok() };
            seen.insert(key.into(), v);
        }
        seen[key].clone().context("MailPoint nemá povolený přístup k heslu v Klíčence. Ukonči ho, spusť znovu a zvol „Vždy povolit“, nebo zadej heslo znovu v nastavení účtu.")
    }
    fn set(&self, key: &str, secret: &str) -> Result<()> {
        let mut seen = self.seen.lock().unwrap();
        // Odmítnutý záznam patří jiné verzi aplikace; nový bude patřit téhle.
        if seen.get(key) == Some(&None) { self.inner.delete(key).ok(); }
        self.inner.set(key, secret)?;
        seen.insert(key.into(), Some(secret.into()));
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<()> { let mut seen = self.seen.lock().unwrap(); self.inner.delete(key)?; seen.remove(key); Ok(()) }
}

#[cfg(feature = "keychain")]
pub struct Keychain;

#[cfg(feature = "keychain")]
impl Vault for Keychain {
    fn get(&self, key: &str) -> Result<String> {
        keyring::Entry::new("MailPoint", key)?.get_password().map_err(|e| if matches!(e, keyring::Error::NoEntry) { Missing.into() } else { e.into() })
    }
    fn set(&self, key: &str, secret: &str) -> Result<()> {
        keyring::Entry::new("MailPoint", key)?.set_password(secret).context("Heslo nejde uložit do klíčenky")
    }
    fn delete(&self, key: &str) -> Result<()> {
        match keyring::Entry::new("MailPoint", key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("systém neposkytl náhodná data");
    b
}

/// Soubor s hesly zašifrovanými klíčem odvozeným z hesla serveru (Argon2id).
pub struct FileVault { path: PathBuf, cipher: ChaCha20Poly1305, data: Mutex<HashMap<String, String>> }

impl FileVault {
    pub fn open(path: &Path, password: &str) -> Result<Self> {
        let data: HashMap<String, String> = if path.exists() {
            serde_json::from_slice(&std::fs::read(path)?).context("Soubor s hesly je poškozený")?
        } else { HashMap::new() };
        let fresh = !data.contains_key("_salt");
        if fresh && !data.is_empty() { bail!("Soubor s hesly je poškozený") }
        let salt = if fresh { random::<16>().to_vec() } else { B64.decode(&data["_salt"])? };
        let mut key = [0u8; 32];
        argon2::Argon2::default().hash_password_into(password.as_bytes(), &salt, &mut key).map_err(|e| anyhow!("{e}"))?;
        let v = FileVault { path: path.into(), cipher: ChaCha20Poly1305::new(Key::from_slice(&key)), data: Mutex::new(data) };
        if fresh {
            v.data.lock().unwrap().insert("_salt".into(), B64.encode(salt));
            v.set("_check", "ok")?;
        } else if v.get("_check").is_err() {
            bail!("Heslo serveru neodpovídá uloženým datům")
        }
        Ok(v)
    }
    fn save(&self, d: &HashMap<String, String>) -> Result<()> {
        let tmp = self.path.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(d)?)?;
        #[cfg(unix)]
        std::fs::set_permissions(&tmp, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        std::fs::rename(tmp, &self.path)?;
        Ok(())
    }
}

impl Vault for FileVault {
    fn get(&self, key: &str) -> Result<String> {
        let raw = B64.decode(self.data.lock().unwrap().get(key).context("Heslo není uložené")?)?;
        if raw.len() < 12 { bail!("Soubor s hesly je poškozený") }
        let plain = self.cipher.decrypt(Nonce::from_slice(&raw[..12]), &raw[12..]).map_err(|_| anyhow!("Heslo nejde dešifrovat"))?;
        Ok(String::from_utf8(plain)?)
    }
    fn set(&self, key: &str, secret: &str) -> Result<()> {
        let nonce = random::<12>();
        let mut raw = nonce.to_vec();
        raw.extend(self.cipher.encrypt(Nonce::from_slice(&nonce), secret.as_bytes()).map_err(|_| anyhow!("Šifrování selhalo"))?);
        let mut d = self.data.lock().unwrap();
        d.insert(key.into(), B64.encode(raw));
        self.save(&d)
    }
    fn delete(&self, key: &str) -> Result<()> {
        let mut d = self.data.lock().unwrap();
        d.remove(key);
        self.save(&d)
    }
}
