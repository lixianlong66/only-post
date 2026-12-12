//! SQLite owns the workspace. Only migration and explicit backup export read every detail.
use super::*;
use core_api::{defaults, err, module, text};
use rusqlite::{Connection, OptionalExtension, params};
use std::{path::PathBuf, time::Duration};

pub trait Sql<T> {
    fn io(self) -> io::Result<T>;
}
impl<T> Sql<T> for rusqlite::Result<T> {
    fn io(self) -> io::Result<T> {
        self.map_err(io::Error::other)
    }
}

pub const DB: &str = "only-post.db";
const SCHEMA: &str = r#"
PRAGMA user_version=1;
CREATE TABLE state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision INTEGER NOT NULL,complete INTEGER NOT NULL);
INSERT INTO state VALUES(1,0,0);
CREATE TABLE requests(id TEXT PRIMARY KEY, pos INTEGER NOT NULL, revision INTEGER NOT NULL,
 module TEXT NOT NULL, folder TEXT, method TEXT, path TEXT, operation_id TEXT, quick INTEGER NOT NULL,
 name TEXT,url TEXT, flags TEXT NOT NULL);
CREATE INDEX display_order ON requests(pos);
CREATE INDEX folders ON requests(module,folder);
CREATE INDEX operation ON requests(module,operation_id) WHERE quick=0;
CREATE INDEX route ON requests(module,method,path) WHERE quick=0;
CREATE TABLE details(id TEXT PRIMARY KEY REFERENCES requests ON DELETE CASCADE, value TEXT NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE documents(module TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE items(domain TEXT NOT NULL,pos INTEGER NOT NULL,module TEXT,name TEXT,kind TEXT,value TEXT NOT NULL,PRIMARY KEY(domain,pos));
CREATE INDEX by_module ON items(domain,module,pos);
"#;
pub const LISTS: &[&str] = &[
    "resources",
    "history",
    "trash",
    "connections",
    "envs",
    "stars",
    "commonFields",
];
pub const UI: &[&str] = &[
    "modules",
    "folders",
    "moduleFolders",
    "envs",
    "env",
    "stars",
    "commonFields",
    "debug",
    "check",
    "proxy",
    "_generation",
];

pub fn validate_cfg(cfg: &V) -> io::Result<()> {
    if !cfg.is_object() {
        return Err(err("settings 应为对象"));
    }
    for k in LISTS.iter().copied().chain(["modules", "folders"]) {
        if cfg.get(k).is_some_and(|v| !v.is_array()) {
            return Err(err(format!("{k} 应为数组")));
        }
    }
    for k in ["specs", "moduleFolders"] {
        if cfg.get(k).is_some_and(|v| {
            !v.is_object()
                || v.as_object().unwrap().values().any(|x| {
                    if k == "specs" {
                        !x.is_object()
                            || x.get("paths").is_some_and(|p| !p.is_object())
                            || x.get("components").is_some_and(|p| !p.is_object())
                    } else {
                        !x.is_array()
                    }
                })
        }) {
            return Err(err(format!("{k} 格式错误")));
        }
    }
    for k in ["envs", "resources", "connections", "history", "trash"] {
        for x in cfg[k].as_array().into_iter().flatten() {
            if !x.is_object() || (k == "envs" && x.get("vars").is_some_and(|v| !v.is_object())) {
                return Err(err(format!("{k} 记录无效")));
            }
        }
    }
    Ok(())
}

fn legacy(dir: &Path) -> io::Result<(Vec<V>, V, Vec<PathBuf>)> {
    let mut files = Vec::new();
    let mut read = |name: &str, empty: V| -> io::Result<V> {
        let path = dir.join(name);
        if !path.try_exists()? {
            return Ok(empty);
        }
        let bytes = fs::read(&path).map_err(|e| err(format!("{name}: {e}")))?;
        files.push(path);
        serde_json::from_slice(&bytes).map_err(|e| err(format!("{name}: {e}")))
    };
    let v2 = dir.join("workspace-v2.json").try_exists()?;
    let (rows, cfg) = if v2 {
        let mut v = read("workspace-v2.json", V::Null)?;
        if !v.is_object() {
            return Err(err("workspace-v2.json 根节点应为对象"));
        }
        (v["requests"].take(), v["settings"].take())
    } else {
        (
            read("requests.json", json!([]))?,
            read("settings.json", json!({}))?,
        )
    };
    let source = if v2 {
        "workspace-v2.json"
    } else {
        "requests.json"
    };
    let V::Array(rows) = rows else {
        return Err(err(format!("{source} 缺少 requests 数组")));
    };
    let mut ids = std::collections::HashSet::new();
    for (i, r) in rows.iter().enumerate() {
        if text(r, "id").is_empty()
            || !ids.insert(text(r, "id"))
            || ["name", "url", "method"].iter().any(|k| !r[*k].is_string())
            || ["group", "body", "headers"]
                .iter()
                .any(|k| r.get(*k).is_some_and(|v| !v.is_null() && !v.is_string()))
            || r.get("extra")
                .is_some_and(|e| !e.is_null() && !e.is_object())
        {
            return Err(err(format!(
                "{source} 第 {} 条请求字段无效或 ID 重复",
                i + 1
            )));
        }
    }
    validate_cfg(&cfg).map_err(|e| {
        err(format!(
            "{}: {e}",
            if v2 { source } else { "settings.json" }
        ))
    })?;
    Ok((rows, defaults(cfg), files))
}

fn verify(c: &Connection) -> io::Result<()> {
    let ok: String = c
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .io()?;
    if ok != "ok"
        || c.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |r| r.get::<_, bool>(0),
        )
        .io()?
    {
        return Err(err("SQLite 完整性或外键检查失败"));
    }
    Ok(())
}
fn migrate(dir: &Path, path: &Path) -> io::Result<()> {
    let (rows, cfg, files) = legacy(dir)?;
    if !files.is_empty() {
        let backup = dir.join(format!("before-sqlite-{}", token()));
        fs::create_dir(&backup)?;
        for file in files {
            fs::copy(&file, backup.join(file.file_name().unwrap()))?;
        }
    }
    // A killed migration leaves only an unpublished unique staging file. Never reuse it.
    let tmp = dir.join(format!("migration-{}.tmp", token()));
    let mut c = Connection::open(&tmp).io()?;
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;")
        .io()?;
    let tx = c.transaction().io()?;
    tx.execute_batch(SCHEMA).io()?;
    for (pos, row) in rows.iter().enumerate() {
        put(&tx, row, pos as i64, 0)?;
    }
    for (k, v) in cfg.as_object().unwrap() {
        write_domain(&tx, k, v, None)?;
    }
    let mut index = 0;
    {
        let mut stmt = tx
            .prepare("SELECT value FROM requests JOIN details USING(id) ORDER BY pos")
            .io()?;
        let mut found = stmt.query([]).io()?;
        while let Some(row) = found.next().io()? {
            if rows.get(index) != Some(&decode(row.get(0).io()?)?) {
                return Err(err("请求迁移校验失败"));
            }
            index += 1;
        }
    }
    if index != rows.len() || all_settings(&tx)? != cfg {
        return Err(err("工作区迁移校验失败"));
    }
    verify(&tx)?;
    tx.execute("UPDATE state SET complete=1", []).io()?;
    tx.commit().io()?;
    c.close().map_err(|(_, e)| io::Error::other(e))?;
    if path.try_exists()? {
        return Err(err("目标库已存在"));
    }
    fs::rename(tmp, path)
}

pub fn open(dir: &Path) -> io::Result<Connection> {
    let path = dir.join(DB);
    if !path.try_exists()? {
        for suffix in ["-wal", "-shm", "-journal"] {
            if dir.join(format!("{DB}{suffix}")).try_exists()? {
                return Err(err("主库缺失，存在未恢复的 SQLite 日志"));
            }
        }
        migrate(dir, &path)?;
    }
    let c = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).io()?;
    c.busy_timeout(Duration::from_secs(5)).io()?;
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).io()?;
    if version != 1 {
        return Err(err(format!(
            "only-post.db 版本 {version} 不受支持或迁移未完成"
        )));
    }
    if !c
        .query_row("SELECT complete=1 FROM state WHERE singleton=1", [], |r| {
            r.get::<_, bool>(0)
        })
        .io()?
    {
        return Err(err("only-post.db 迁移未完成"));
    }
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")
        .io()?;
    // Refuse a partially damaged schema before exposing the agent or accepting writes.
    let required = config(&c, &["modules", "moduleFolders", "folders"], None)?;
    if required.as_object().unwrap().len() != 3
        || c.query_row(
            "SELECT count(*) FROM settings WHERE key IN ('envs','specs','resources')",
            [],
            |row| row.get::<_, i64>(0),
        )
        .io()?
            != 3
    {
        return Err(err("only-post.db 缺少必要的工作区设置"));
    }
    validate_cfg(&required)?;
    c.prepare("SELECT id,value FROM requests JOIN details USING(id) LIMIT 0")
        .io()?;
    Ok(c)
}
pub fn revision(c: &Connection) -> io::Result<i64> {
    c.query_row("SELECT revision FROM state", [], |r| r.get(0))
        .io()
}
fn decode(s: String) -> io::Result<V> {
    Ok(serde_json::from_str(&s)?)
}
pub fn get(c: &Connection, id: &str) -> io::Result<(V, i64)> {
    let (value, rev) = c
        .query_row(
            "SELECT value,revision FROM requests JOIN details USING(id) WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .io()?
        .ok_or_else(|| err("接口不存在"))?;
    Ok((decode(value)?, rev))
}
pub fn rows(c: &Connection, m: Option<&str>) -> io::Result<Vec<V>> {
    let sql = if m.is_some() {
        "SELECT value FROM requests JOIN details USING(id) WHERE module=?1 ORDER BY pos"
    } else {
        "SELECT value FROM requests JOIN details USING(id) WHERE ?1 IS NULL ORDER BY pos"
    };
    values(c, sql, [m])
}
fn values(c: &Connection, sql: &str, p: impl rusqlite::Params) -> io::Result<Vec<V>> {
    c.prepare(sql)
        .io()?
        .query_map(p, |r| r.get(0))
        .io()?
        .map(|x| decode(x.io()?))
        .collect()
}
pub fn list(c: &Connection, ui: bool) -> io::Result<V> {
    let mut stmt=c.prepare("SELECT id,name,folder,method,url,module,quick,pos,revision,flags FROM requests ORDER BY pos").io()?;
    let mut q = stmt.query([]).io()?;
    let mut out = vec![];
    while let Some(r) = q.next().io()? {
        let s = |i| r.get::<_, Option<String>>(i).io();
        let mut v = json!({"id":s(0)?,"name":s(1)?,"group":s(2)?,"method":s(3)?,"url":s(4)?});
        if ui {
            v["pos"] = json!(r.get::<_, i64>(7).io()?);
            v["rev"] = json!(r.get::<_, i64>(8).io()?);
            v["extra"] = decode(r.get(9).io()?)?;
            if v["group"].is_null() {
                v["group"] = json!("默认分组")
            }
        } else {
            v["module"] = json!(s(5)?);
            v["quick"] = json!(r.get::<_, bool>(6).io()?);
        }
        out.push(v)
    }
    Ok(V::Array(out))
}
pub fn summary(r: &V, pos: i64, rev: i64) -> V {
    let e = &r["extra"];
    let cases: Vec<_> = e["cases"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|x| x.is_object())
        .map(|x| json!({"name":x["name"]}))
        .collect();
    json!({"id":r["id"],"name":r["name"],"group":r["group"].as_str().unwrap_or("默认分组"),"method":r["method"],"url":r["url"],"pos":pos,"rev":rev,
        "extra":{"module":module(r),"quick":e["quick"]==true,"status":e["status"],"tags":e["tags"],"cases":cases}})
}
pub fn put(c: &Connection, r: &V, pos: i64, rev: i64) -> io::Result<V> {
    let id = text(r, "id");
    let short = summary(r, pos, rev);
    let e = &r["extra"];
    c.prepare_cached("INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET pos=excluded.pos,revision=excluded.revision,module=excluded.module,folder=excluded.folder,method=excluded.method,path=excluded.path,operation_id=excluded.operation_id,quick=excluded.quick,name=excluded.name,url=excluded.url,flags=excluded.flags").io()?.execute(params![id,pos,rev,module(r),r["group"].as_str(),text(r,"method"),spec::path(r),e["operation"]["operationId"].as_str(),e["quick"]==true,text(r,"name"),text(r,"url"),short["extra"].to_string()]).io()?;
    c.prepare_cached(
        "INSERT INTO details VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
    )
    .io()?
    .execute(params![id, r.to_string()])
    .io()?;
    Ok(short)
}

pub fn read_domain(c: &Connection, key: &str, m: Option<&str>) -> io::Result<Option<V>> {
    let Some(raw) = c
        .query_row("SELECT value FROM settings WHERE key=?", [key], |r| {
            r.get(0)
        })
        .optional()
        .io()?
    else {
        return Ok(None);
    };
    if key == "specs" {
        let mut v = json!({});
        let mut stmt = c
            .prepare("SELECT module,value FROM documents WHERE ?1 IS NULL OR module=?1")
            .io()?;
        let mut q = stmt.query([m]).io()?;
        while let Some(r) = q.next().io()? {
            v[r.get::<_, String>(0).io()?] = decode(r.get(1).io()?)?;
        }
        Ok(Some(v))
    } else if LISTS.contains(&key) {
        let items = if let Some(module) = m.filter(|_| key == "resources") {
            values(
                c,
                "SELECT value FROM items WHERE domain=?1 AND module=?2 ORDER BY pos",
                [key, module],
            )?
        } else {
            values(
                c,
                "SELECT value FROM items WHERE domain=? ORDER BY pos",
                [key],
            )?
        };
        Ok(Some(V::Array(items)))
    } else {
        Ok(Some(decode(raw)?))
    }
}
pub fn config(c: &Connection, keys: &[&str], m: Option<&str>) -> io::Result<V> {
    let mut cfg = json!({});
    for &key in keys {
        if let Some(v) = read_domain(c, key, m)? {
            cfg[key] = v
        }
    }
    Ok(cfg)
}
pub fn resource_index(c: &Connection) -> io::Result<V> {
    let mut stmt = c
        .prepare("SELECT module,name,kind FROM items WHERE domain='resources' ORDER BY pos")
        .io()?;
    let items=stmt.query_map([],|r|Ok(json!({"module":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?}))).io()?.collect::<rusqlite::Result<Vec<_>>>().io()?;
    Ok(V::Array(items))
}
fn all_settings(c: &Connection) -> io::Result<V> {
    let keys = c
        .prepare("SELECT key FROM settings")
        .io()?
        .query_map([], |r| r.get(0))
        .io()?
        .collect::<rusqlite::Result<Vec<String>>>()
        .io()?;
    config(
        c,
        &keys.iter().map(String::as_str).collect::<Vec<_>>(),
        None,
    )
}
pub fn write_domain(c: &Connection, key: &str, v: &V, m: Option<&str>) -> io::Result<()> {
    let raw = if key == "specs" {
        if let Some(m) = m {
            c.execute("DELETE FROM documents WHERE module=?", [m])
                .io()?;
        } else {
            c.execute("DELETE FROM documents", []).io()?;
        }
        for (name, doc) in v.as_object().ok_or_else(|| err("无效文档"))? {
            c.execute(
                "INSERT INTO documents VALUES(?,?)",
                params![name, doc.to_string()],
            )
            .io()?;
        }
        "{}".to_string()
    } else if LISTS.contains(&key) {
        let scope = m.filter(|_| key == "resources");
        let positions = c
            .prepare(
                "SELECT pos FROM items WHERE domain=?1 AND (?2 IS NULL OR module=?2) ORDER BY pos",
            )
            .io()?
            .query_map(params![key, scope], |r| r.get(0))
            .io()?
            .collect::<rusqlite::Result<Vec<i64>>>()
            .io()?;
        let mut end: i64 = c
            .query_row(
                "SELECT COALESCE(MAX(pos),-1) FROM items WHERE domain=?",
                [key],
                |r| r.get(0),
            )
            .io()?;
        let items = v.as_array().ok_or_else(|| err("设置应为数组"))?;
        for (i, x) in items.iter().enumerate() {
            let pos = positions.get(i).copied().unwrap_or_else(|| {
                end += 1;
                end
            });
            c.prepare_cached("INSERT INTO items VALUES(?,?,?,?,?,?) ON CONFLICT(domain,pos) DO UPDATE SET module=excluded.module,name=excluded.name,kind=excluded.kind,value=excluded.value WHERE items.value<>excluded.value").io()?.execute(params![key,pos,text(x,"module"),text(x,"name"),text(x,"kind"),x.to_string()]).io()?;
        }
        for p in positions.iter().skip(items.len()) {
            c.execute(
                "DELETE FROM items WHERE domain=? AND pos=?",
                params![key, p],
            )
            .io()?;
        }
        "[]".to_owned()
    } else {
        v.to_string()
    };
    c.execute("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value",params![key,raw]).io()?;
    Ok(())
}

pub fn backup(c: &Connection, dir: &Path) -> io::Result<PathBuf> {
    let key = token();
    let path = dir.join(format!("backup-incomplete-{key}"));
    fs::create_dir(&path)?;
    let file = path.join(DB);
    c.backup(rusqlite::MAIN_DB, &file, None).io()?;
    let copy = Connection::open(&file).io()?;
    copy.execute_batch("PRAGMA journal_mode=DELETE;").io()?;
    verify(&copy)?;
    let snapshot = json!({"requests":rows(&copy,None)?,"settings":all_settings(&copy)?});
    let bytes = serde_json::to_vec(&snapshot)?;
    if serde_json::from_slice::<V>(&bytes)? != snapshot {
        return Err(err("JSON 备份校验错误"));
    }
    fs::write(path.join("workspace-v2.json"), bytes)?;
    drop(copy);
    let ready = dir.join(format!("backup-{key}"));
    fs::rename(path, &ready)?;
    Ok(ready)
}
