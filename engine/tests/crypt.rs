//! Šifrovaná zpráva s přílohou cestou přes testovací server.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use mailpoint_engine::{vault::FileVault, Engine};
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn encrypted_mail_over_server() {
    let (Ok(imap), Ok(smtp)) = (std::env::var("MP_TEST_IMAP"), std::env::var("MP_TEST_SMTP")) else { eprintln!("přeskočeno: chybí testovací server"); return };
    let (imap, smtp): (u16, u16) = (imap.parse().unwrap(), smtp.parse().unwrap());
    let dir = std::env::temp_dir().join(format!("mp-crypt-live-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let e = Engine::open(&dir.join("mail.db"), Arc::new(FileVault::open(&dir.join("v.json"), "test-heslo-serveru").unwrap()), true).unwrap();
    let acc = json!({"name":"T","fullName":"Jan Test","address":"demo@a.example","color":"#fff","username":"demouser","imapHost":"127.0.0.1","imapPort":imap,"smtpHost":"127.0.0.1","smtpPort":smtp,"insecureLocal":true});
    let a = e.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.unwrap()["id"].as_str().unwrap().to_string();
    e.call("crypt.create", json!({ "account": a })).await.unwrap();
    let send = |to: &str, subject: &str| e.call("mail.send", json!({ "accountId": a, "to": to, "cc": "", "bcc": "", "subject": subject, "body": "Žluťoučké tajemství", "html": "<b>Žluťoučké tajemství</b>",
        "files": [{ "name": "plán.txt", "data": B64.encode("obsah přílohy") }], "crypt": "pgp", "sign": true, "encrypt": true }));
    // Bez klíče příjemce zpráva neodejde.
    assert!(send("nekdo@b.example", "Crypt bez klíče").await.is_err());
    send("demo@a.example", "Crypt živě").await.unwrap();
    e.call("mail.sync", json!({})).await.unwrap();
    let list = e.call("mail.list", json!({})).await.unwrap();
    assert!(!list.to_string().contains("Crypt bez klíče"));
    let m = list.as_array().unwrap().iter().find(|m| m["subject"] == "Crypt živě" && m["folder"] == "sent").unwrap().clone();
    // Na server ani do místní databáze se text nedostane.
    let raw = B64.decode(e.call("mail.export", json!({ "id": m["id"] })).await.unwrap()["data"].as_str().unwrap()).unwrap();
    let raw = String::from_utf8_lossy(&raw).into_owned();
    assert!(raw.contains("BEGIN PGP MESSAGE") && !raw.contains("tajemstv") && !raw.contains("txt") && !m.to_string().contains("tajemstv"));
    let o = e.call("mail.open", json!({ "id": m["id"] })).await.unwrap();
    assert_eq!((o["encrypted"].as_bool(), o["signed"].as_str(), o["files"][0]["name"].as_str()), (Some(true), Some("good"), Some("plán.txt")), "{o}");
    assert!(o["html"].as_str().unwrap().contains("Žluťoučké tajemství"));
    let f = e.call("mail.attachment", json!({ "id": m["id"], "index": o["files"][0]["index"], "open": true })).await.unwrap();
    assert_eq!(B64.decode(f["data"].as_str().unwrap()).unwrap(), "obsah přílohy".as_bytes());
    // Přeposlání jinam vezme přílohu z rozbalené zprávy.
    e.call("mail.send", json!({ "accountId": a, "to": "nekdo@b.example", "cc": "", "bcc": "", "subject": "Crypt dál", "body": "x", "files": [], "forwardOf": m["id"], "opened": true })).await.unwrap();
    e.call("mail.sync", json!({})).await.unwrap();
    let list = e.call("mail.list", json!({})).await.unwrap();
    let m = list.as_array().unwrap().iter().find(|m| m["subject"] == "Crypt dál").unwrap().clone();
    assert_eq!(m["attachments"][0]["name"], "plán.txt", "{m}");
    std::fs::remove_dir_all(dir).unwrap();
}
