//! Volitelné úpravy textu místním modelem přes Ollamu. Text nikdy neopustí počítač: adresa je pevná.
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tokio::sync::Notify;

pub struct Ai { base: String, pull: Mutex<Value>, stop_pull: Notify, stop_run: Notify }

impl Ai {
    pub fn new(base: Option<String>) -> Self { Ai { base: base.unwrap_or("http://127.0.0.1:11434".into()), pull: Mutex::new(Value::Null), stop_pull: Notify::new(), stop_run: Notify::new() } }
    fn http(&self) -> Result<reqwest::Client> { Ok(reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(3)).redirect(reqwest::redirect::Policy::none()).build()?) }

    pub async fn status(&self) -> Result<Value> {
        let r = self.http()?.get(format!("{}/api/tags", self.base)).timeout(Duration::from_secs(4)).send().await;
        let list = match r { Ok(r) if r.status().is_success() => r.json::<Value>().await.ok(), _ => None };
        let models = list.as_ref().and_then(|v| v["models"].as_array()).map(|l| l.iter().map(|m| json!({ "name": m["name"], "size": m["size"] })).collect::<Vec<_>>());
        Ok(json!({ "running": models.is_some(), "models": models.unwrap_or_default(), "pull": *self.pull.lock().unwrap() }))
    }

    /// Stažení modelu. Průběh se čte přes `status`.
    pub async fn download(&self, model: &str) -> Result<Value> {
        { let mut p = self.pull.lock().unwrap(); if !p.is_null() { bail!("Model se už stahuje") } *p = json!({ "model": model, "done": 0, "total": 0 }); }
        let r = tokio::select! { r = self.pull(model) => r, _ = self.stop_pull.notified() => Err(anyhow::anyhow!("Stahování zastaveno. Příště naváže, kde skončilo.")) };
        *self.pull.lock().unwrap() = Value::Null;
        r.map(|_| Value::Null)
    }
    async fn pull(&self, model: &str) -> Result<()> {
        let mut r = self.http()?.post(format!("{}/api/pull", self.base)).json(&json!({ "model": model })).send().await.context("Ollama neběží")?;
        let (mut rest, mut done) = (Vec::new(), false);
        while let Some(c) = r.chunk().await.context("Stahování se přerušilo")? {
            rest.extend_from_slice(&c);
            while let Some(i) = rest.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = rest.drain(..=i).collect();
                let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
                if let Some(e) = v["error"].as_str() { bail!("Model nejde stáhnout: {e}") }
                if v["status"] == "success" { done = true }
                // Model má několik částí, velikost udává ta největší.
                let (t, mut p) = (v["total"].as_i64().unwrap_or(0), self.pull.lock().unwrap());
                if t > 0 && t >= p["total"].as_i64().unwrap_or(0) { p["total"] = json!(t); p["done"] = json!(v["completed"].as_i64().unwrap_or(0)); }
            }
        }
        if !done { bail!("Stahování se přerušilo") }
        Ok(())
    }

    pub async fn run(&self, model: &str, system: &str, text: &str) -> Result<Value> {
        let ask = async {
            let r = self.http()?.post(format!("{}/api/chat", self.base)).timeout(Duration::from_secs(300)).json(&json!({
                "model": model, "stream": false, "think": false, "keep_alive": "10m", "options": { "temperature": 0.2, "num_ctx": 8192, "num_predict": 3000 },
                "messages": [{ "role": "system", "content": system }, { "role": "user", "content": text }],
            })).send().await.map_err(|e| anyhow::anyhow!(if e.is_timeout() { "AI neodpověděla do pěti minut. Zkus kratší text." } else { "Ollama neběží. Spusť ji a zkus to znovu." }))?;
            let v: Value = r.json().await.context("Ollama vrátila nečitelnou odpověď")?;
            if let Some(e) = v["error"].as_str() { bail!("Ollama hlásí chybu: {e}") }
            if v["done_reason"] == "length" { bail!("Text je na jedno zpracování moc dlouhý. Označ jen jeho část.") }
            let out = v["message"]["content"].as_str().unwrap_or("").trim();
            if out.is_empty() { bail!("AI nevrátila žádný text. Zkus to znovu.") }
            Ok(json!({ "text": out }))
        };
        tokio::select! { r = ask => r, _ = self.stop_run.notified() => bail!("Zrušeno") }
    }
    pub fn stop(&self, what: &str) { if what == "pull" { self.stop_pull.notify_waiters() } else { self.stop_run.notify_waiters() } }
}
