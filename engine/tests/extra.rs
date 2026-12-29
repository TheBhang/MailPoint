//! Import, export a automatická odpověď proti testovacímu serveru.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use mailpoint_engine::{vault::FileVault, Engine};
use serde_json::{json, Value};
use std::sync::Arc;

#[tokio::test]
async fn files_and_away() {
    let (Ok(imap), Ok(smtp)) = (std::env::var("MP_TEST_IMAP"), std::env::var("MP_TEST_SMTP")) else { eprintln!("přeskočeno: chybí testovací server"); return };
    let (imap, smtp): (u16, u16) = (imap.parse().unwrap(), smtp.parse().unwrap());
    let dir = std::env::temp_dir().join(format!("mp-extra-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let e = Engine::open(&dir.join("mail.db"), Arc::new(FileVault::open(&dir.join("v.json"), "test-heslo-serveru").unwrap()), true).unwrap();
    let acc = json!({"name":"T","fullName":"Jan Test","address":"demo@a.example","color":"#fff","username":"demouser","imapHost":"127.0.0.1","imapPort":imap,"smtpHost":"127.0.0.1","smtpPort":smtp,"insecureLocal":true});
    let a = e.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.unwrap()["id"].as_str().unwrap().to_string();
    e.call("mail.sync", json!({})).await.unwrap();
    let mail = |id: &str, extra: &str| B64.encode(format!("From: Petr <petr@b.example>\nTo: demo@a.example\nSubject: Extra {id}\nMessage-ID: <{id}@extra.example>\nDate: Tue, 01 Dec 2020 10:00:00 +0100\n{extra}\nPříliš žluťoučký\n"));
    let add = |l: Vec<String>| e.call("mail.import", json!({ "account": a, "folder": "inbox", "messages": l }));
    let r = add(vec![mail("i1", ""), mail("i2", "List-Id: <k.b.example>\n"), B64.encode("nesmysl")]).await.unwrap();
    assert_eq!(r, json!({ "added": 2, "same": 0, "bad": 1 }));
    // Druhý pokus nic nezdvojí.
    assert_eq!(add(vec![mail("i1", ""), mail("i2", "")]).await.unwrap(), json!({ "added": 0, "same": 2, "bad": 0 }));
    e.call("mail.sync", json!({})).await.unwrap();
    let list = e.call("mail.list", json!({})).await.unwrap();
    let find = |l: &Value, s: &str| l.as_array().unwrap().iter().find(|m| m["subject"] == s).cloned().unwrap_or_else(|| panic!("chybí {s}"));
    let one = find(&list, "Extra i1");
    assert_eq!((one["unread"].as_bool(), one["date"].as_i64()), (Some(false), Some(1_606_813_200_000)));
    let f = e.call("mail.export", json!({ "id": one["id"] })).await.unwrap();
    assert_eq!(f["name"], "Extra i1.eml");
    let raw = String::from_utf8(B64.decode(f["data"].as_str().unwrap()).unwrap()).unwrap();
    assert!(raw.contains("Message-ID: <i1@extra.example>\r\n") && raw.contains("Příliš žluťoučký"));

    let away = |id: &Value| e.call("mail.away", json!({ "id": id, "subject": "Jsem pryč zkouška", "text": "Vrátím se." }));
    assert_eq!(away(&find(&list, "Extra i2")["id"]).await.unwrap()["sent"], false);
    assert_eq!(away(&one["id"]).await.unwrap(), json!({ "sent": true, "warning": null }));
    e.call("mail.sync", json!({})).await.unwrap();
    let sent = find(&e.call("mail.list", json!({})).await.unwrap(), "Jsem pryč zkouška");
    assert_eq!((sent["folder"].as_str(), sent["to"].as_str(), &sent["thread"]), (Some("sent"), Some("petr@b.example"), &one["thread"]));
    let raw = B64.decode(e.call("mail.export", json!({ "id": sent["id"] })).await.unwrap()["data"].as_str().unwrap()).unwrap();
    let raw = String::from_utf8_lossy(&raw).into_owned();
    assert!(raw.contains("Auto-Submitted: auto-replied") && raw.contains("In-Reply-To: <i1@extra.example>"), "{raw}");
    std::fs::remove_dir_all(dir).unwrap();
}
