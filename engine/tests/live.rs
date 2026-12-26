//! Celý průchod proti skutečnému IMAP a SMTP serveru v tomto počítači.
//! Spouští se s MP_TEST_IMAP a MP_TEST_SMTP (porty); viz README.
use mailpoint_engine::{vault::FileVault, Engine};
use serde_json::{json, Value};
use futures::TryStreamExt;
use std::sync::{atomic::{AtomicU32, Ordering}, Arc};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

fn find<'a>(l: &'a Value, subject: &str) -> &'a Value {
    l.as_array().unwrap().iter().find(|m| m["subject"] == subject).unwrap_or_else(|| panic!("chybí {subject}: {l:#}"))
}

#[tokio::test]
async fn full_flow() {
    let (Ok(imap), Ok(smtp)) = (std::env::var("MP_TEST_IMAP"), std::env::var("MP_TEST_SMTP")) else { eprintln!("přeskočeno: chybí testovací server"); return };
    let (imap, smtp): (u16, u16) = (imap.parse().unwrap(), smtp.parse().unwrap());
    let raw = async_imap::Client::new(tokio::net::TcpStream::connect(("127.0.0.1", imap)).await.unwrap());
    let mut raw = { let mut c = raw; c.read_response().await.unwrap(); c.login("demouser", "demopass").await.map_err(|e| e.0).unwrap() };
    raw.create("Sent").await.ok();
    let mime = "From: =?utf-8?Q?Kl=C3=A1ra?= <klara@a.example>\r\nTo: demo@a.example\r\nSubject: =?utf-8?Q?P=C5=99=C3=ADloha?=\r\nMessage-ID: <one@a.example>\r\nDate: Mon, 21 Dec 2026 10:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Ahoj <b>světe</b></p>\r\n--b\r\nContent-Type: application/pdf; name=a.pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n--b--\r\n";
    raw.append("INBOX", None, None, mime).await.unwrap();
    let big = format!("From: v@a.example\r\nTo: demo@a.example\r\nSubject: Velka\r\nMessage-ID: <big@a.example>\r\n\r\nzacatek\r\n{}", "x".repeat(70).to_string().repeat(1) + &"\r\nradek textu".repeat(60_000));
    raw.append("INBOX", None, None, big).await.unwrap();

    let dir = std::env::temp_dir().join(format!("mp-live-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let vault = Arc::new(FileVault::open(&dir.join("v.json"), "test-heslo-serveru").unwrap());
    let e = Engine::open(&dir.join("mail.db"), vault.clone(), true).unwrap();
    let acc = json!({"name":"TEST","fullName":"Jan Test","address":"demo@a.example","color":"#fff","username":"demouser","imapHost":"127.0.0.1","imapPort":imap,"smtpHost":"127.0.0.1","smtpPort":smtp,"insecureLocal":true});
    assert!(e.call("accounts.add", json!({"account":acc,"password":"spatne"})).await.is_err());
    let account = e.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.unwrap()["id"].as_str().unwrap().to_string();

    // Bez výslovného povolení se nešifrované spojení nepoužije.
    let secrets = vault.clone();
    let strict = Engine::open(&dir.join("strict.db"), vault, false).unwrap();
    assert!(strict.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.is_err());

    let r = e.call("mail.sync", json!({})).await.unwrap();
    assert_eq!(r["errors"], json!([])); assert_eq!(r["newIds"], json!([]));
    let l = e.call("mail.list", json!({})).await.unwrap();
    let count = l.as_array().unwrap().len();
    let m = find(&l, "Příloha");
    assert_eq!(m["fromName"], "Klára"); assert_eq!(m["unread"], true); assert_eq!(m["attachments"][0]["name"], "a.pdf");
    assert!(find(&l, "Velka")["body"].as_str().unwrap().starts_with("zacatek"));
    let id = m["id"].as_str().unwrap().to_string();
    assert!(e.call("mail.body", json!({"id":id})).await.unwrap()["html"].as_str().unwrap().contains("<b>světe</b>"));
    assert_eq!(e.call("mail.attachment", json!({"id":id,"index":0})).await.unwrap()["data"], "QUJD");

    e.call("mail.update", json!({"ids":[id],"unread":false,"flagged":true})).await.unwrap();
    e.call("mail.update", json!({"ids":[id],"folder":"trash"})).await.unwrap();
    assert_eq!(e.call("mail.sync", json!({})).await.unwrap()["errors"], json!([]));
    let l = e.call("mail.list", json!({})).await.unwrap();
    let m = find(&l, "Příloha");
    assert_eq!((m["id"].as_str().unwrap(), &m["folder"], &m["unread"], &m["flagged"]), (id.as_str(), &json!("trash"), &json!(false), &json!(true)));
    assert_eq!(l.as_array().unwrap().len(), count, "nic se neztratilo ani nezdvojilo");
    // Návrat hned po přesunu, bez ruční synchronizace mezi tím.
    e.call("mail.update", json!({"ids":[id],"folder":"archive"})).await.unwrap();
    e.call("mail.update", json!({"ids":[id],"folder":"inbox"})).await.unwrap();
    e.call("mail.sync", json!({})).await.unwrap();
    assert_eq!(find(&e.call("mail.list", json!({})).await.unwrap(), "Příloha")["folder"], "inbox");

    let r = e.call("mail.send", json!({"accountId":account,"to":"x@b.example","subject":"Re: Příloha","body":"Díky","replyTo":id,"files":[{"name":"č.txt","data":"QUJD"}]})).await.unwrap();
    assert_eq!(r["warning"], Value::Null); assert_eq!(r["thread"], "one@a.example");
    let r = e.call("mail.send", json!({"accountId":account,"to":"x@b.example","subject":"Hlidat","body":"?"})).await.unwrap();
    e.call("mail.sync", json!({"full":false})).await.unwrap();
    assert_eq!(find(&e.call("mail.list", json!({})).await.unwrap(), "Hlidat")["thread"], r["thread"], "odpověď se pozná podle konverzace");
    // Odhlášení: hlavička se uloží při stažení, u dříve stažené zprávy se dočte.
    assert_eq!(e.call("mail.unsubscribe", json!({"id":id})).await.unwrap(), Value::Null);
    raw.append("INBOX", None, None, "From: news@a.example\r\nSubject: Letak\r\nMessage-ID: <letak@a.example>\r\nList-Unsubscribe: <mailto:off@b.example?subject=pryc>\r\n\r\nakce").await.unwrap();
    e.call("mail.sync", json!({"full":false})).await.unwrap();
    let letak = find(&e.call("mail.list", json!({})).await.unwrap(), "Letak")["id"].clone();
    for _ in 0..2 {
        assert_eq!(e.call("mail.unsubscribe", json!({"id":letak})).await.unwrap(), json!({"kind":"mail","target":"off@b.example","url":null}));
        assert_eq!(rusqlite::Connection::open(dir.join("mail.db")).unwrap().execute("UPDATE messages SET unsub=NULL WHERE subject='Letak'", []).unwrap(), 1);
    }
    assert_eq!(e.call("mail.unsubscribeNow", json!({"id":letak})).await.unwrap()["warning"], Value::Null);
    raw.append("INBOX", None, None, "From: n@a.example\r\nSubject: Nova\r\nMessage-ID: <new@a.example>\r\n\r\nahoj").await.unwrap();
    let r = e.call("mail.sync", json!({})).await.unwrap();
    assert_eq!(r["newIds"].as_array().unwrap().len(), 1);
    let l = e.call("mail.list", json!({})).await.unwrap();
    assert_eq!(find(&l, "Nova")["id"], r["newIds"][0]);
    assert_eq!(find(&l, "Re: Příloha")["folder"], "sent"); assert_eq!(find(&l, "Re: Příloha")["attachments"][0]["name"], "č.txt");

    assert_eq!(e.call("state.put", json!({"rev":0,"state":{"a":1}})).await.unwrap()["rev"], 1);
    assert_eq!(e.call("state.put", json!({"rev":0,"state":{"a":2}})).await.unwrap()["conflict"], true);
    assert_eq!(e.call("state.get", json!({})).await.unwrap()["state"]["a"], 1);

    // Vlastní složka včetně diakritiky, přesun tam a zpět.
    e.call("folders.create", json!({"account":account,"name":"Práce"})).await.unwrap();
    e.call("mail.sync", json!({})).await.unwrap();
    let fl = e.call("folders.list", json!({})).await.unwrap();
    let own = fl.as_array().unwrap().iter().find(|f| f["title"] == "Práce").expect("vlastní složka")["key"].clone();
    e.call("mail.update", json!({"ids":[id],"folder":own})).await.unwrap();
    e.call("mail.sync", json!({"full":false})).await.unwrap();
    let l = e.call("mail.list", json!({})).await.unwrap();
    assert_eq!((&find(&l, "Příloha")["folder"], &find(&l, "Příloha")["id"]), (&own, &json!(id)));

    // Přesun jiným programem: ID i štítky zůstanou.
    raw.select("INBOX").await.unwrap();
    let uid = raw.uid_search("SUBJECT Nova").await.unwrap().into_iter().next().unwrap();
    let nova = find(&l, "Nova")["id"].clone();
    raw.uid_mv(uid.to_string(), "Pr&AOE-ce").await.unwrap();
    e.call("mail.sync", json!({"full":false})).await.unwrap();
    assert_eq!(find(&e.call("mail.list", json!({})).await.unwrap(), "Nova")["id"], nova);

    // HTML s obrázkem, skrytá kopie.
    let r = e.call("mail.send", json!({"accountId":account,"to":"x@b.example","bcc":"tajny@b.example","subject":"Html","body":"Ahoj","html":"<b>Ahoj</b><img src=\"data:image/png;base64,QUJD\">"})).await.unwrap();
    assert_eq!(r["warning"], Value::Null);
    e.call("mail.sync", json!({"full":false})).await.unwrap();
    let l = e.call("mail.list", json!({})).await.unwrap();
    let html = find(&l, "Html");
    assert_eq!(html["attachments"], json!([]), "vložený obrázek není příloha");
    let b = e.call("mail.body", json!({"id":html["id"]})).await.unwrap();
    assert!(b["html"].as_str().unwrap().contains("data:image/png;base64,QUJD"), "{b}"); assert_eq!(b["text"].as_str().unwrap().trim(), "Ahoj");
    raw.select("Sent").await.unwrap();
    let sent: Vec<_> = raw.fetch("1:*", "BODY.PEEK[]").await.unwrap().try_collect().await.unwrap();
    assert!(!sent.iter().any(|m| String::from_utf8_lossy(m.body().unwrap()).contains("tajny@")), "skrytá kopie neprosákne");
    assert!(e.call("contacts.list", json!({})).await.unwrap().to_string().contains("x@b.example"));

    // Velká zpráva se dočte při otevření.
    let v = find(&l, "Velka")["id"].clone();
    let t = e.call("mail.body", json!({"id":v})).await.unwrap();
    assert!(t["text"].as_str().unwrap().len() > 650_000 && t["note"].is_null());

    // Historie, hledání místní i na serveru.
    raw.create("Velka slozka").await.unwrap();
    for i in 0..420 { raw.append("Velka slozka", Some("(\\Seen)"), None, format!("From: h@a.example\r\nSubject: Historie {i}\r\nMessage-ID: <h{i}@a.example>\r\n\r\nžluťoučký kůň {i}x")).await.unwrap(); }
    let r = e.call("mail.sync", json!({})).await.unwrap();
    assert_eq!(r["errors"], json!([]));
    let n = |l: &Value| l.as_array().unwrap().iter().filter(|m| m["folder"] == "x:Velka slozka").count();
    assert_eq!(n(&e.call("mail.list", json!({})).await.unwrap()), 300);
    assert_eq!(e.call("mail.search", json!({"text":"KUN 419x"})).await.unwrap().as_array().unwrap().len(), 1);
    assert_eq!(e.call("mail.search", json!({"text":"kun 5x"})).await.unwrap().as_array().unwrap().iter().count(), 30);
    assert_eq!(e.call("mail.search", json!({"text":"kun 5x -15x"})).await.unwrap().as_array().unwrap().len(), 27);
    let r = e.call("mail.searchServer", json!({"text":"Historie 7x"})).await.unwrap();
    assert_eq!(r["errors"], json!([])); assert!(r["found"].as_u64().unwrap() >= 1);
    let fl = e.call("folders.list", json!({})).await.unwrap();
    assert!(fl.as_array().unwrap().iter().any(|f| f["key"] == "x:Velka slozka" && f["more"] == true));
    e.call("mail.older", json!({"account":account,"folder":"x:Velka slozka"})).await.unwrap();
    assert_eq!(n(&e.call("mail.list", json!({})).await.unwrap()), 420);
    assert_eq!(e.call("mail.sync", json!({})).await.unwrap(), json!({"newIds":[],"errors":[],"changed":false}), "bez změn se nic nehlásí");

    // Trvale smazat jde jen z koše a jen vybrané.
    assert!(e.call("mail.purge", json!({"ids":[id]})).await.is_err());
    e.call("mail.update", json!({"ids":[id, nova],"folder":"trash"})).await.unwrap();
    e.call("mail.purge", json!({"ids":[id]})).await.unwrap();
    e.call("mail.sync", json!({})).await.unwrap();
    let l = e.call("mail.list", json!({})).await.unwrap();
    assert!(!l.as_array().unwrap().iter().any(|m| m["id"] == json!(id))); assert_eq!(find(&l, "Nova")["folder"], "trash");

    // Okamžité upozornění na novou poštu.
    let hits = AtomicU32::new(0);
    let push = async { tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        raw.append("INBOX", None, None, "From: p@a.example\r\nSubject: Push\r\nMessage-ID: <push@a.example>\r\n\r\nx").await.unwrap();
        for _ in 0..50 { if hits.load(Ordering::SeqCst) > 0 { return } tokio::time::sleep(std::time::Duration::from_millis(100)).await; } };
    tokio::select! { _ = e.watch(&account, || { hits.fetch_add(1, Ordering::SeqCst); }) => {}, _ = push => {} }
    assert!(hits.load(Ordering::SeqCst) > 0, "IDLE nehlásil novou zprávu");

    assert!(e.call("accounts.password", json!({"id":account,"password":"spatne"})).await.is_err());
    // Chybějící heslo: účet se ohlásí a stejná adresa ho jen znovu přihlásí.
    assert_eq!(e.call("accounts.locked", json!({})).await.unwrap(), json!([]));
    assert!(e.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.is_err());
    mailpoint_engine::vault::Vault::delete(&*secrets, &account).unwrap();
    assert_eq!(e.call("accounts.locked", json!({})).await.unwrap(), json!([account]));
    assert_eq!(e.call("accounts.add", json!({"account":acc,"password":"demopass"})).await.unwrap()["id"], json!(account));
    assert_eq!(e.call("accounts.locked", json!({})).await.unwrap(), json!([]));
    e.call("accounts.update", json!({"id":account,"signature":"<b>Jan</b>"})).await.unwrap();
    assert_eq!(e.call("accounts.list", json!({})).await.unwrap()[0]["signature"], "<b>Jan</b>");

    e.call("accounts.remove", json!({"id":account})).await.unwrap();
    assert_eq!(e.call("mail.list", json!({})).await.unwrap(), json!([]));
    raw.select("INBOX").await.unwrap();
    assert!(raw.uid_search("ALL").await.unwrap().len() >= 2, "odebrání účtu nesmaže poštu na serveru");
    std::fs::remove_dir_all(dir).ok();
}

/// Přihlášení Microsoft proti náhradnímu přihlašovacímu a IMAP serveru.
#[tokio::test]
async fn microsoft_login() {
    let Ok(smtp) = std::env::var("MP_TEST_SMTP") else { return };
    let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::env::set_var("MP_TEST_OAUTH", format!("http://{}", http.local_addr().unwrap()));
    let polls = Arc::new(AtomicU32::new(0));
    tokio::spawn(async move { loop {
        let (mut c, _) = http.accept().await.unwrap();
        let mut b = vec![0; 8192]; let mut n = 0;
        let req = loop { n += c.read(&mut b[n..]).await.unwrap(); let t = String::from_utf8_lossy(&b[..n]).to_string();
            if let Some((h, body)) = t.split_once("\r\n\r\n") { let len: usize = h.to_lowercase().split("content-length: ").nth(1).unwrap().lines().next().unwrap().parse().unwrap(); if body.len() >= len { break t } } };
        let v = if req.contains("/devicecode") { json!({"device_code":"dev","user_code":"ABCD","verification_uri":"https://microsoft.com/devicelogin","interval":1}) }
            else if req.contains("refresh_token&") || req.contains("grant_type=refresh_token") { assert!(req.contains("refresh_token=R1")); json!({"access_token":"A2","refresh_token":"R2","expires_in":3600}) }
            else if polls.fetch_add(1, Ordering::SeqCst) == 0 { json!({"error":"authorization_pending"}) } else { json!({"access_token":"A1","refresh_token":"R1","expires_in":3600}) };
        let v = v.to_string();
        c.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{v}", v.len()).as_bytes()).await.unwrap();
    } });
    let imap = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = imap.local_addr().unwrap().port();
    let seen = Arc::new(std::sync::Mutex::new(vec![]));
    let log = seen.clone();
    tokio::spawn(async move { loop {
        let (c, _) = imap.accept().await.unwrap(); let log = log.clone();
        tokio::spawn(async move {
            let (r, mut w) = c.into_split(); let mut r = BufReader::new(r).lines();
            w.write_all(b"* OK ready\r\n").await.unwrap();
            while let Ok(Some(l)) = r.next_line().await {
                let (tag, cmd) = l.split_once(' ').unwrap();
                if cmd.starts_with("AUTHENTICATE XOAUTH2") { w.write_all(b"+ \r\n").await.unwrap(); let x = r.next_line().await.unwrap().unwrap();
                    use base64::Engine as _; log.lock().unwrap().push(String::from_utf8(base64::engine::general_purpose::STANDARD.decode(x).unwrap()).unwrap()); }
                let extra = if cmd.starts_with("LIST") { "* LIST () \"/\" INBOX\r\n" } else if cmd.starts_with("CAPABILITY") { "* CAPABILITY IMAP4rev1\r\n" }
                    else if cmd.starts_with("EXAMINE") { "* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n" } else { "" };
                w.write_all(format!("{extra}{tag} OK done\r\n").as_bytes()).await.unwrap();
            }
        });
    } });
    let dir = std::env::temp_dir().join(format!("mp-oauth-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let e = Engine::open(&dir.join("mail.db"), Arc::new(FileVault::open(&dir.join("v.json"), "test-heslo-serveru").unwrap()), true).unwrap();
    let s = e.call("oauth.start", json!({"clientId":"cid"})).await.unwrap();
    assert_eq!(s["userCode"], "ABCD");
    let acc = json!({"name":"O","fullName":"J","address":"j@outlook.example","color":"#fff","username":"j@outlook.example","imapHost":"127.0.0.1","imapPort":port,"smtpHost":"127.0.0.1","smtpPort":smtp.parse::<u16>().unwrap(),"insecureLocal":true});
    let p = json!({"clientId":"cid","deviceCode":"dev","account":acc});
    assert_eq!(e.call("oauth.finish", p.clone()).await.unwrap()["pending"], true);
    assert_eq!(e.call("oauth.finish", p).await.unwrap()["clientId"], "cid");
    assert_eq!(e.call("mail.sync", json!({})).await.unwrap()["errors"], json!([]));
    assert_eq!(*seen.lock().unwrap(), ["user=j@outlook.example\x01auth=Bearer A1\x01\x01", "user=j@outlook.example\x01auth=Bearer A2\x01\x01"]);
    std::fs::remove_dir_all(dir).ok();
}
