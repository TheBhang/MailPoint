//! Kontrola pravopisu podle českého slovníku přímo v aplikaci.
use serde_json::{json, Map, Value};
use std::{collections::{BTreeSet, HashMap}, sync::OnceLock};

/// Běžná slova z e-mailů, u kterých je po odebrání háčků nejpravděpodobnější jen jedna podoba.
const COMMON: &str = "můžu můžeš může můžeme můžete posílám posíláme posíláte posílají zasílám zasíláme přiložený přiložená přiloženou přílohou mají vám vaším vaší naší nám mě též účtu účty dodání doručení jednání řešení Vánoce úctou přání zpoždění důležité \
rádi víte paní práci samozřejmě určitě žádné žádná žádný žádám žádáme září krásný šťastný napíšu vážený vážená vážení pěkný příjemný který která kterým zboží prosím děkuji děkujeme zdravím přes před při již než máme středu neděli týdne přeji stále práce května října červen dáme dobře";
/// Tahle slova mají i bez háčků svůj význam (mam, patek, zprava), proto se mění jen v textu psaném celém bez háčků.
const BARE: &str = "pošlu dobrý mám máš máte měl měla nemám nemáš nemáte žádost však úterý pátek květen nový termínu termíny zpráva rád dám posílá posíláš hezký";
fn plain(c: char) -> char { match c { 'á' => 'a', 'č' => 'c', 'ď' => 'd', 'é' | 'ě' => 'e', 'í' => 'i', 'ň' => 'n', 'ó' => 'o', 'ř' => 'r', 'š' => 's', 'ť' => 't', 'ú' | 'ů' => 'u', 'ý' => 'y', 'ž' => 'z', c => c } }
fn preferred(w: &str, bare: bool) -> Option<&'static str> {
    static M: OnceLock<[HashMap<String, &'static str>; 2]> = OnceLock::new();
    let m = M.get_or_init(|| [COMMON, BARE].map(|l| l.split_whitespace().map(|x| (x.to_lowercase().chars().map(plain).collect(), x)).collect()));
    m[0].get(w).or_else(|| if bare { m[1].get(w) } else { None }).copied()
}

fn dict() -> &'static spellbook::Dictionary {
    static D: OnceLock<spellbook::Dictionary> = OnceLock::new();
    D.get_or_init(|| spellbook::Dictionary::new(include_str!("../dict/cs.aff"), include_str!("../dict/cs.dic")).expect("přibalený slovník je platný"))
}
const ALPHABET: &str = "aábcčdďeéěfghiíjklmnňoópqrřsštťuúůvwxyýzž";
fn forms(c: char) -> &'static str {
    match c { 'a' | 'á' => "aá", 'c' | 'č' => "cč", 'd' | 'ď' => "dď", 'e' | 'é' | 'ě' => "eéě", 'i' | 'í' => "ií", 'n' | 'ň' => "nň", 'o' | 'ó' => "oó", 'r' | 'ř' => "rř",
        's' | 'š' => "sš", 't' | 'ť' => "tť", 'u' | 'ú' | 'ů' => "uúů", 'y' | 'ý' => "yý", 'z' | 'ž' => "zž", _ => "" }
}
/// Slova, která se liší jen háčky a čárkami, od nejmenšího počtu změn. Přidá i ta s jednou změnou navíc, ať je vidět, že volba není jistá.
fn accents(w: &[char]) -> Vec<String> {
    let (mut level, mut found) = (vec![(w.to_vec(), 0)], Vec::new());
    for _ in 1..=4 {
        let mut next = Vec::new();
        for (word, from) in &level {
            for i in *from..word.len() { for f in forms(w[i]).chars().filter(|f| *f != w[i]) { let mut x = word.clone(); x[i] = f; next.push((x, i + 1)); } }
            if next.len() > 30_000 { return found }
        }
        let good: BTreeSet<String> = next.iter().map(|(x, _)| x.iter().collect::<String>()).filter(|x| dict().check(x)).collect();
        let last = !found.is_empty();
        // Háček nebo čárku, které už pisatel napsal, další možnosti neberou.
        found.extend(good.into_iter().filter(|x| !last || w.iter().zip(x.chars()).all(|(a, b)| *a == b || a.is_ascii())));
        if last { return found }
        level = next;
    }
    found
}
/// Jeden překlep: prohozená, chybějící, přebytečná nebo jiná písmena.
fn typos(w: &[char]) -> Vec<String> {
    let (mut swapped, mut rest) = (Vec::new(), Vec::new());
    for i in 0..w.len() {
        if i + 1 < w.len() && w[i] != w[i + 1] { let mut x = w.to_vec(); x.swap(i, i + 1); swapped.push(x); }
        let y = match w[i] { 'i' => 'y', 'y' => 'i', 'í' => 'ý', 'ý' => 'í', _ => ' ' };
        if y != ' ' { let mut x = w.to_vec(); x[i] = y; swapped.push(x); }
        let mut x = w.to_vec(); x.remove(i); rest.push(x);
    }
    for i in 0..=w.len() { for c in ALPHABET.chars() {
        let mut x = w.to_vec(); x.insert(i, c); rest.push(x);
        if i < w.len() && c != w[i] { let mut x = w.to_vec(); x[i] = c; rest.push(x); }
    } }
    let mut out: Vec<String> = Vec::new();
    for x in swapped.into_iter().chain(rest) { let x: String = x.into_iter().collect(); if !out.contains(&x) && dict().check(&x) { out.push(x) } }
    out
}
/// Pro neznámá slova vrátí návrhy a jestli je první z nich jednoznačný.
pub fn check(words: &[String]) -> Value {
    let mut out = Map::new();
    // Česky psaný text má háček nebo čárku skoro v každém druhém slově.
    let bare = words.iter().filter(|w| !w.is_ascii()).count() * 5 < words.len();
    for w in words.iter().filter(|w| w.chars().count() < 40) {
        let upper = w.chars().next().is_some_and(char::is_uppercase);
        if let Some(x) = preferred(&w.to_lowercase(), bare) {
            let x: String = if upper { let mut c = x.chars(); c.next().into_iter().flat_map(char::to_uppercase).chain(c).collect() } else { x.into() };
            out.insert(w.clone(), json!({ "list": [x], "sure": true }));
            continue;
        }
        if dict().check(w) { continue }
        let low: Vec<char> = w.to_lowercase().chars().collect();
        let mut list = accents(&low);
        // Kdo píše háčky, nejspíš některý jen vynechat nechtěl: tam je jistá jen délka samohlásky.
        let mut sure = list.len() == 1 && (low.iter().all(char::is_ascii) || low.iter().zip(list[0].chars()).all(|(a, b)| *a == b || "aáeéiíoóuúůyý".contains(*a) && "aáeéiíoóuúůyý".contains(b)));
        if !sure && !list.is_empty() { for x in typos(&low) { if !list.contains(&x) { list.push(x) } } }
        if list.is_empty() { list = typos(&low); sure = list.len() == 1 && low.len() > 3; }
        if list.is_empty() && low.len() < 25 { dict().suggest(&low.iter().collect::<String>(), &mut list); }
        list.truncate(6);
        if upper { for x in &mut list { let mut c = x.chars(); if let Some(f) = c.next() { *x = f.to_uppercase().chain(c).collect() } } }
        out.insert(w.clone(), json!({ "list": list, "sure": sure }));
    }
    Value::Object(out)
}
#[cfg(test)]
mod tests {
    use serde_json::json;
    #[test]
    fn czech() {
        let t = std::time::Instant::now();
        let words = ["Dobrý", "nejneobhospodařovávatelnějšími", "posílam", "Prosim", "dekuji", "smlovuu", "schuzku", "prijdu", "zitra", "nejaky", "vyjímka", "standartní", "přijedme", "Novákovi", "odpovězte", "pondeli", "potrebujeme", "ktery", "mohly", "příde"].map(String::from);
        let v = super::check(&words);
        println!("{:?} {v:#}", t.elapsed());
        let first = |w: &str| (v[w]["list"][0].as_str().unwrap_or("").to_owned(), v[w]["sure"].as_bool().unwrap_or(false));
        for (a, b) in [("posílam", "posílám"), ("Prosim", "Prosím"), ("dekuji", "děkuji"), ("schuzku", "schůzku"), ("zitra", "zítra"), ("ktery", "který")] { assert_eq!(first(a), (b.into(), true), "{a}") }
        assert_eq!(v["příde"]["sure"], false);
        let check = |l: &str| super::check(&l.split(' ').map(String::from).collect::<Vec<_>>());
        let v = check("Dobry posilam muzu mam patek vazeny krasny jednani reseni zprava");
        for (a, b) in [("Dobry", "Dobrý"), ("posilam", "posílám"), ("muzu", "můžu"), ("mam", "mám"), ("patek", "pátek"), ("vazeny", "vážený"), ("krasny", "krásný"), ("jednani", "jednání"), ("reseni", "řešení"), ("zprava", "zpráva")] { assert_eq!((v[a]["list"][0].as_str(), v[a]["sure"].as_bool()), (Some(b), Some(true)), "{a}") }
        // V textu s háčky zůstanou správná slova na pokoji.
        assert_eq!(check("Přijel zprava a přišel král kvůli žákům z patek"), json!({}));
        for ok in ["Dobrý", "odpovězte", "mohly"] { assert!(v[ok].is_null(), "{ok}") }
    }
}
