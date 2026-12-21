use super::*;
use crate::storage::{self as sql, Sql};
use rusqlite::{Connection, OptionalExtension};
use std::collections::BTreeSet;
use std::path::PathBuf;
pub fn text<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
pub fn err(s: impl Into<String>) -> io::Error {
    io::Error::other(s.into())
}
pub fn module(r: &V) -> &str {
    r["extra"]["module"].as_str().unwrap_or("默认模块")
}
pub fn ensure_module(cfg: &mut V, m: &str) {
    if !cfg["modules"].as_array().unwrap().iter().any(|x| x == m) {
        cfg["modules"].as_array_mut().unwrap().push(json!(m))
    }
}
fn modules<'a>(db: &'a [V], cfg: &'a V) -> BTreeSet<&'a str> {
    cfg["modules"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(V::as_str)
        .chain(db.iter().map(module))
        .chain(
            cfg["resources"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|x| x["module"].as_str()),
        )
        .collect()
}
pub fn defaults(mut cfg: V) -> V {
    let defaults = json!({"env":"开发环境","envs":[{"name":"开发环境","base":"http://localhost:8080","vars":{}}],"modules":["默认模块"],"resources":[],"folders":[],"moduleFolders":{},"specs":{}});
    for (k, v) in defaults.as_object().unwrap() {
        if cfg.get(k).is_none() {
            cfg[k] = v.clone()
        }
    }
    cfg
}

#[derive(Default)]
struct Changes {
    rows: Vec<V>,
    front: Option<String>,
    delete: Option<String>,
    snapshot: Option<(&'static str, V)>,
    settings: serde_json::Map<String, V>,
    scope: Option<String>,
}
struct Preview {
    key: String,
    revision: i64,
    changes: Changes,
    report: V,
}
pub struct Store {
    pub conn: Connection,
    pub project_id: String,
    dir: PathBuf,
    preview: Option<Preview>,
    pending_previews: std::collections::HashMap<String, Preview>,
    pub event: V,
}
impl Store {
    pub fn load(dir: &Path) -> io::Result<Self> {
        let conn = sql::open(dir)?;
        let project_id: String = conn
            .query_row(
                "SELECT id FROM projects ORDER BY visit DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .io()?;
        sql::check_project(&conn, &project_id)?;
        Ok(Self {
            conn,
            project_id,
            dir: dir.to_owned(),
            preview: None,
            pending_previews: Default::default(),
            event: V::Null,
        })
    }
    pub fn activate(&mut self, project: String) {
        self.preview = None;
        self.project_id = project;
        self.event = V::Null;
    }
    // The worker serializes store access. Restore the editor context before
    // dispatching any response, including errors. Never update visit history.
    pub fn for_project<T>(
        &mut self,
        target: Option<&str>,
        run: impl FnOnce(&mut Self) -> io::Result<T>,
    ) -> io::Result<T> {
        let Some(id) = target else { return run(self) };
        let background = id != self.project_id;
        if background {
            sql::revision(&self.conn, id).map_err(|_| err("目标项目不存在或不可用"))?;
        }
        let editor = std::mem::replace(&mut self.project_id, id.to_owned());
        let editor_preview = self.preview.take();
        self.preview = self.pending_previews.remove(id);
        let result = run(self);
        if let Some(plan) = self.preview.take() {
            self.pending_previews.insert(id.to_owned(), plan);
        }
        self.preview = editor_preview;
        self.project_id = editor;
        if background {
            self.event = V::Null;
        }
        result
    }
    pub fn network(&self, id: &str) -> io::Result<(V, V)> {
        let (row, _) = sql::get(&self.conn, &self.project_id, id)?;
        Ok((
            row,
            sql::config(&self.conn, &self.project_id, &["env", "envs"], None)?,
        ))
    }
    fn commit(&mut self, revision: i64, changes: Changes) -> io::Result<()> {
        let project = self.project_id.as_str();
        let tx = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .io()?;
        if sql::revision(&tx, project)? != revision {
            return Err(err("工作区已变化，请重新加载或预览"));
        }
        let mut patch = json!({});
        let mut updated = Vec::new();
        let rev = revision + 1;
        if let Some(id) = &changes.delete
            && tx
                .execute(
                    "DELETE FROM requests WHERE project_id=? AND id=?",
                    [project, id],
                )
                .io()?
                != 1
        {
            return Err(err("接口不存在"));
        }
        if let Some((key, row)) = &changes.snapshot {
            let limit = if *key == "history" { 50 } else { 30 };
            tx.execute("INSERT INTO items(project_id,domain,pos,value)
                SELECT ?1,?2,COALESCE(MIN(pos),0)-1,?3 FROM items WHERE project_id=?1 AND domain=?2",
                rusqlite::params![project,key,row.to_string()]).io()?;
            tx.execute("DELETE FROM items WHERE project_id=?1 AND domain=?2 AND pos IN
                (SELECT pos FROM items WHERE project_id=?1 AND domain=?2 ORDER BY pos LIMIT -1 OFFSET ?3)",
                rusqlite::params![project,key,limit]).io()?;
            tx.execute(
                "INSERT OR IGNORE INTO settings VALUES(?,?,'[]')",
                [project, *key],
            )
            .io()?;
        }
        let mut end: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(pos),-1) FROM requests WHERE project_id=?",
                [project],
                |r| r.get(0),
            )
            .io()?;
        for row in changes.rows {
            let id = text(&row, "id");
            let pos = if changes.front.as_deref() == Some(id) {
                tx.query_row(
                    "SELECT COALESCE(MIN(pos),0)-1 FROM requests WHERE project_id=?",
                    [project],
                    |r| r.get(0),
                )
                .io()?
            } else {
                tx.query_row(
                    "SELECT pos FROM requests WHERE project_id=? AND id=?",
                    [project, id],
                    |r| r.get(0),
                )
                .optional()
                .io()?
                .unwrap_or_else(|| {
                    end += 1;
                    end
                })
            };
            updated.push(sql::put(&tx, project, &row, pos, rev)?)
        }
        for (k, v) in changes.settings {
            sql::write_domain(&tx, project, &k, &v, changes.scope.as_deref())?;
            if k == "resources" {
                patch["resources"] = V::Array(
                    v.as_array()
                        .unwrap()
                        .iter()
                        .map(|x| json!({"name":x["name"],"module":x["module"],"kind":x["kind"]}))
                        .collect(),
                );
                patch["resourceModule"] = json!(changes.scope);
            } else if sql::UI.contains(&k.as_str()) {
                patch[&k] = v
            }
        }
        tx.execute(
            "UPDATE state SET revision=? WHERE project_id=?",
            rusqlite::params![rev, project],
        )
        .io()?;
        tx.commit().io()?;
        self.preview = None;
        self.event = json!({"rev":rev,"rows":updated,"deleted":changes.delete,"snapshot":changes.snapshot.map(|x|x.0),"settings":patch});
        Ok(())
    }

    pub fn bootstrap(c: &Connection, project: &str) -> io::Result<V> {
        let mut cfg = sql::config(c, project, sql::UI, None)?;
        cfg["resources"] = sql::resource_index(c, project)?;
        let mut res = json!({"settings":cfg,"rev":sql::revision(c,project)?});
        res["rows"] = sql::list(c, project, true)?;
        Ok(res)
    }

    pub fn execute(&mut self, n: &str, a: &V) -> io::Result<V> {
        self.event = V::Null;
        let c = &self.conn;
        let project = self.project_id.as_str();
        let id = text(a, "id");
        let m = a["module"].as_str().unwrap_or("默认模块");
        if m.trim().is_empty() {
            return Err(err("模块不能为空"));
        }
        match n {
            "bootstrap" => return Self::bootstrap(c, project),
            "load_domain" => {
                let key = text(a, "key");
                if !matches!(key, "connections" | "history" | "trash" | "resources") {
                    return Err(err("未知设置"));
                }
                return Ok(sql::read_domain(c, project, key, Some(m))?.unwrap_or(json!([])));
            }
            "backup_workspace" => return Ok(json!({"path":sql::backup(c,project,&self.dir)?})),
            "export_requests" => return Ok(V::Array(sql::rows(c, project, None)?)),
            "list_requests" => return sql::list(c, project, false),
            "get_request" => return Ok(sql::get(c, project, id)?.0),
            "detail" => {
                let (row, rev) = sql::get(c, project, id)?;
                return Ok(json!({"row":row,"rev":rev}));
            }
            "validate_openapi" => {
                spec::validate(&a["document"])?;
                return Ok(json!({"valid":true}));
            }
            "apply_changes" => {
                if !self
                    .preview
                    .as_ref()
                    .is_some_and(|p| p.key == a["previewId"])
                {
                    return Err(err("预览过期或工作区已变化，请重新预览"));
                }
                let p = self.preview.take().unwrap();
                self.commit(p.revision, p.changes)?;
                return Ok(p.report);
            }
            _ => (),
        }
        let revision = sql::revision(c, project)?;
        let mut changes = Changes::default();
        let mut db = vec![];
        let mut cfg = json!({});
        let mut scope = Some(m);
        let mut has_operation = false;
        let mut extra_arg = None;
        let mut module_names = BTreeSet::new();
        match n {
            "push_history" => {
                if !a.is_object() {
                    return Err(err("无效历史记录"));
                }
                changes.snapshot = Some(("history", a.clone()));
                self.commit(revision, changes)?;
                return Ok(json!({"ok":true}));
            }
            "save_settings" => {
                let patch = a["patch"].as_object().ok_or_else(|| err("缺少设置"))?;
                if a["_generation"]
                    != sql::read_domain(c, project, "_generation", None)?.unwrap_or(V::Null)
                {
                    return Err(err("设置已被其他操作更新，请重试"));
                }
                validate_patch(patch)?;
                let mut keys: Vec<_> = patch.keys().map(String::as_str).collect();
                if patch.contains_key("resources") {
                    keys.push("specs");
                }
                cfg = sql::config(c, project, &keys, scope)?;
                if let Some(items) = patch.get("resources") {
                    let models = |v: &V| {
                        v.as_array()
                            .unwrap()
                            .iter()
                            .filter(|x| x["kind"] == "数据模型")
                            .cloned()
                            .collect::<Vec<_>>()
                    };
                    if models(items) != models(&cfg["resources"]) {
                        db = sql::rows(c, project, scope)?
                    }
                }
            }
            "create_request" | "update_request" | "delete_request" | "recycle" | "save_cases"
            | "move_request" | "get_mock" | "save_mock" | "list_cases" | "create_case"
            | "update_case" | "delete_case" => {
                if n != "create_request" {
                    let (row, version) = sql::get(c, project, id)?;
                    if a.get("expectedRev")
                        .is_some_and(|x| x.as_i64() != Some(version))
                    {
                        return Err(err("接口已更新，请重新加载或确认覆盖"));
                    }
                    db.push(row)
                }
                if matches!(n, "delete_request" | "recycle") {
                    changes.delete = Some(id.to_owned());
                    if n == "recycle" {
                        changes.snapshot = Some(("trash", db.pop().unwrap()))
                    }
                    self.commit(revision, changes)?;
                    return Ok(json!({"id":id}));
                }
                if matches!(n, "create_request" | "update_request")
                    && a["extra"].get("operation").is_some()
                {
                    if !a["extra"]["operation"].is_object() {
                        return Err(err("operation 应为对象"));
                    }
                    let target = module(a);
                    scope = Some(target);
                    // Unchanged definitions (e.g. saving debug headers) only need one row.
                    has_operation = db.first().is_none_or(|old| {
                        module(old) != target
                            || old["extra"]["operation"] != a["extra"]["operation"]
                            || old["extra"]["quick"] != a["extra"]["quick"]
                            || a.get("method").is_some_and(|v| v != &old["method"])
                            || (a.get("url").is_some() && spec::path(a) != spec::path(old))
                    });
                    if has_operation {
                        cfg = sql::config(c, project, &["resources", "specs"], scope)?;
                        let related = sql::rows(c, project, scope)?;
                        db.extend(related.into_iter().filter(|x| x["id"] != id));
                    }
                }
                if matches!(n, "move_request" | "save_cases") {
                    let mut extra = db[0].get("extra").cloned().unwrap_or(json!({}));
                    if n == "save_cases" {
                        if !a["cases"].is_array() {
                            return Err(err("无效用例"));
                        }
                        extra["cases"] = a["cases"].clone();
                        extra_arg = Some(json!({"id":id,"extra":extra}));
                    } else {
                        extra["module"] = json!(m);
                        extra["quick"] = json!(a["quick"] == true);
                        extra_arg = Some(json!({"id":id,"group":a["group"],"extra":extra}));
                    }
                }
            }
            "list_modules" | "create_module" | "update_module" | "delete_module" => {
                scope = Some(text(a, "name"));
                cfg = sql::config(
                    c,
                    project,
                    &["modules", "moduleFolders", "resources", "specs"],
                    scope,
                )?;
                module_names.extend(
                    cfg["modules"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter_map(V::as_str)
                        .map(str::to_owned),
                );
                let mut stmt = c
                    .prepare(
                        "SELECT module FROM requests WHERE project_id=?1
                     UNION SELECT module FROM items WHERE project_id=?1 AND domain='resources'",
                    )
                    .io()?;
                for name in stmt.query_map([project], |r| r.get::<_, String>(0)).io()? {
                    module_names.insert(name.io()?);
                }
                if n == "list_modules" {
                    return Ok(json!(module_names));
                }
                let new = text(a, "newName");
                if (n == "create_module" && module_names.contains(text(a, "name")))
                    || (n == "update_module"
                        && (new.trim().is_empty() || module_names.contains(new)))
                {
                    return Err(err("名称已存在或无效"));
                }
                if n != "create_module" {
                    db = sql::rows(c, project, scope)?
                }
            }
            "list_folders" | "create_folder" | "delete_folder" | "move_folder" => {
                cfg = sql::config(c, project, &["modules", "folders", "moduleFolders"], None)?;
                if n == "move_folder" {
                    db = sql::rows(c, project, scope)?
                } else {
                    db = c
                        .prepare(
                            "SELECT DISTINCT folder FROM requests WHERE project_id=? AND module=?",
                        )
                        .io()?
                        .query_map([project, m], |r| {
                            Ok(json!({"group":r.get::<_,Option<String>>(0)?,"extra":{"module":m}}))
                        })
                        .io()?
                        .collect::<rusqlite::Result<Vec<_>>>()
                        .io()?;
                }
            }
            "list_environments" | "save_environment" | "select_environment" | "set_variable"
            | "delete_environment" => {
                cfg = sql::config(c, project, &["env", "envs"], None)?;
            }
            _ => {
                cfg = sql::config(c, project, &["resources", "specs", "modules"], scope)?;
                if matches!(
                    n,
                    "preview_changes"
                        | "sync_openapi"
                        | "import_openapi"
                        | "export_openapi"
                        | "get_model_references"
                        | "create_model"
                        | "update_model"
                        | "delete_model"
                ) {
                    db = sql::rows(c, project, scope)?;
                }
            }
        }
        if n.starts_with("list_") || n.starts_with("get_") || n == "validate_schema" {
            return execute_tool(&mut db, &mut cfg, n, a, m);
        }
        if n == "export_openapi" {
            let doc = if a.get("folder").is_some() || a.get("id").is_some() {
                spec::subset(&mut db, &mut cfg, m, a)?
            } else {
                spec::document(&db, &cfg, m)?
            };
            spec::validate(&doc)?;
            return Ok(doc);
        }
        let before = cfg.clone();
        // Keep only the original serialized rows during module reconciliation. A preview
        // retains the resulting delta, never a second live workspace.
        let previous: std::collections::HashMap<_, _> = db
            .iter()
            .filter(|v| v["id"].is_string())
            .map(|v| (text(v, "id").to_owned(), v.to_string()))
            .collect();
        let result = match n {
            "save_settings" => {
                cfg.as_object_mut()
                    .unwrap()
                    .extend(a["patch"].as_object().unwrap().clone());
                if cfg["resources"] != before["resources"] {
                    if cfg["resources"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|v| v["module"] != m)
                    {
                        return Err(err("资源模块不匹配"));
                    }
                    if !db.is_empty() {
                        spec::refresh(&mut db, &cfg, m)?;
                    }
                }
                json!({"ok":true})
            }
            "preview_changes" | "sync_openapi" | "import_openapi" => {
                let report =
                    spec::import(&mut db, &mut cfg, m, &a["document"], a["folder"].as_str())?;
                if n == "import_openapi"
                    && (before["specs"].get(m).is_some()
                        || report["changes"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|x| !text(x, "action").starts_with("create"))
                        || !report["warnings"].as_array().unwrap().is_empty())
                {
                    return Err(err("已有定义或存在警告，请先使用 preview_changes"));
                }
                report
            }
            "create_request" | "update_request" | "save_cases" | "move_request" => {
                let current = if n == "create_request" {
                    None
                } else {
                    Some(db.remove(0))
                };
                let row = edit_request(current, extra_arg.as_ref().unwrap_or(a))?;
                let r = json!({"id":row["id"]});
                db.insert(0, row);
                changes.front = Some(text(&r, "id").to_owned());
                if has_operation {
                    let target = scope.unwrap();
                    spec::refresh(&mut db, &cfg, target)?;
                    spec::validate(&spec::document(&db, &cfg, target)?)?;
                }
                r
            }
            _ => execute_tool(&mut db, &mut cfg, n, a, m)?,
        };
        for row in db {
            if !row["id"].is_string() {
                continue;
            }
            let key = text(&row, "id");
            let changed = previous.get(key) != Some(&row.to_string());
            if changed || changes.front.as_deref() == Some(key) {
                changes.rows.push(row)
            }
        }
        changes.scope = scope.map(str::to_owned);
        for (k, v) in cfg.as_object().unwrap() {
            if before.get(k) != Some(v) {
                changes.settings.insert(k.clone(), v.clone());
            }
        }
        if !changes.settings.is_empty() && n != "save_settings" {
            changes
                .settings
                .insert("_generation".to_owned(), json!(token()));
        }
        if matches!(n, "preview_changes" | "sync_openapi") {
            let key = token();
            let mut report = result;
            report["previewId"] = json!(key);
            self.preview = Some(Preview {
                key,
                revision,
                changes,
                report: report.clone(),
            });
            return Ok(report);
        }
        if !changes.rows.is_empty() || !changes.settings.is_empty() {
            self.commit(revision, changes)?;
        }
        Ok(result)
    }
}
fn validate_patch(patch: &serde_json::Map<String, V>) -> io::Result<()> {
    for key in patch.keys() {
        if !matches!(
            key.as_str(),
            "sideWidth"
                | "debug"
                | "check"
                | "proxy"
                | "env"
                | "envs"
                | "modules"
                | "folders"
                | "moduleFolders"
                | "stars"
                | "commonFields"
                | "resources"
                | "connections"
                | "trash"
                | "history"
        ) {
            return Err(err("未知设置域"));
        }
    }
    sql::validate_cfg(&V::Object(patch.clone()))
}

fn execute_tool(db: &mut [V], cfg: &mut V, n: &str, a: &V, m: &str) -> io::Result<V> {
    let name = text(a, "name");
    let new = text(a, "newName");
    let bad = || err("名称已存在、无效或目标不存在");
    if n == "list_modules" {
        return Ok(json!(modules(db, cfg)));
    }
    if n.ends_with("_module") {
        if name.is_empty() || name == "默认模块" {
            return Err(bad());
        }
        let all = modules(db, cfg);
        if n == "create_module" {
            if all.contains(name) {
                return Err(bad());
            }
            ensure_module(cfg, name)
        } else {
            if !all.contains(name) || all.contains(new) {
                return Err(bad());
            }
            if n == "delete_module"
                && (db.iter().any(|r| module(r) == name)
                    || cfg["resources"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|x| x["module"] == name)
                    || cfg["moduleFolders"][name]
                        .as_array()
                        .is_some_and(|x| !x.is_empty())
                    || cfg["specs"].get(name).is_some())
            {
                return Err(err("模块非空"));
            }
            cfg["modules"].as_array_mut().unwrap().retain(|x| x != name);
            if n == "update_module" {
                ensure_module(cfg, new);
                for r in db.iter_mut().filter(|r| module(r) == name) {
                    r["extra"]["module"] = json!(new)
                }
                for x in cfg["resources"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .filter(|x| x["module"] == name)
                {
                    x["module"] = json!(new)
                }
                for key in ["moduleFolders", "specs"] {
                    if let Some(v) = cfg[key].as_object_mut().unwrap().remove(name) {
                        cfg[key][new] = v
                    }
                }
            }
        }
        return Ok(json!({"ok":true}));
    }
    if n.ends_with("_folder") || n == "list_folders" {
        let list = if m == "默认模块" {
            &cfg["folders"]
        } else {
            &cfg["moduleFolders"][m]
        };
        let mut dirs = BTreeSet::new();
        for folder in list
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(V::as_str)
            .chain(
                db.iter()
                    .filter(|r| module(r) == m)
                    .map(|r| text(r, "group")),
            )
        {
            let mut g = String::new();
            for part in folder.split('/').filter(|p| !p.is_empty()) {
                if !g.is_empty() {
                    g.push('/')
                }
                g.push_str(part);
                if g != "默认分组" {
                    dirs.insert(g.clone());
                }
            }
        }
        if n == "list_folders" {
            return Ok(json!(dirs));
        }
        let inside = |g: &str| g == name || g.starts_with(&format!("{name}/"));
        if name == "默认分组" || name.split('/').any(str::is_empty) {
            return Err(bad());
        }
        if n == "create_folder" {
            if !dirs.insert(name.to_owned()) {
                return Err(bad());
            }
        } else if !dirs.contains(name) {
            return Err(bad());
        } else if n == "delete_folder" {
            if dirs.iter().any(|s| s != name && inside(s))
                || db
                    .iter()
                    .any(|r| module(r) == m && inside(text(r, "group")))
            {
                return Err(err("目录非空"));
            }
            dirs.remove(name);
        } else {
            if inside(new) || dirs.contains(new) || new.split('/').any(str::is_empty) {
                return Err(bad());
            }
            let rename = |s: &str| format!("{}{}", new, &s[name.len()..]);
            dirs = dirs
                .into_iter()
                .map(|s| if inside(&s) { rename(&s) } else { s })
                .collect();
            for r in db
                .iter_mut()
                .filter(|r| module(r) == m && inside(text(r, "group")))
            {
                r["group"] = json!(rename(text(r, "group")))
            }
        }
        if m == "默认模块" {
            cfg["folders"] = json!(dirs)
        } else {
            cfg["moduleFolders"][m] = json!(dirs)
        }
        ensure_module(cfg, m);
        return Ok(json!({"ok":true}));
    }
    if n.ends_with("_environment") || matches!(n, "list_environments" | "set_variable") {
        let active = cfg["env"].clone();
        let envs = cfg["envs"].as_array_mut().unwrap();
        let pos = envs.iter().position(|v| v["name"] == name);
        match n {
            "list_environments" => {
                return Ok(
                    json!({"current":active,"environments":envs.iter().map(|e|json!({"name":e["name"],"base":e["base"],"keys":e["vars"].as_object().map(|o|o.keys().collect::<Vec<_>>())})).collect::<Vec<_>>()}),
                );
            }
            "save_environment" => {
                if !matches!(url::Url::parse(text(a,"base")),Ok(u) if matches!(u.scheme(),"http"|"https"))
                {
                    return Err(err("前置 URL 无效"));
                }
                if pos.is_none() {
                    envs.push(json!({"name":name,"vars":{}}))
                }
                let i = pos.unwrap_or(envs.len() - 1);
                envs[i]["base"] = a["base"].clone();
                if let Some(vars) = a["vars"].as_object() {
                    if !vars.values().all(V::is_string) {
                        return Err(err("变量值必须是字符串"));
                    }
                    if envs[i]["vars"].is_null() {
                        envs[i]["vars"] = json!({})
                    }
                    envs[i]["vars"]
                        .as_object_mut()
                        .ok_or_else(|| err("环境变量必须为对象"))?
                        .extend(vars.clone());
                }
            }
            "set_variable" => {
                envs[pos.ok_or_else(bad)?]["vars"][text(a, "key")] = a["value"].clone()
            }
            "select_environment" => {
                pos.ok_or_else(bad)?;
                cfg["env"] = json!(name)
            }
            _ => {
                if active == name {
                    return Err(err("请先切换环境"));
                }
                envs.remove(pos.ok_or_else(bad)?);
            }
        }
        return Ok(json!({"ok":true}));
    }

    if n.contains("_case") || n.ends_with("_mock") {
        let r = db
            .iter_mut()
            .find(|r| r["id"] == a["id"])
            .ok_or_else(|| err("接口不存在"))?;
        let d = &a["data"];
        if n == "get_mock" {
            return Ok(r["extra"]["mock"].clone());
        }
        if n == "save_mock" {
            if !d["body"].is_string() || !matches!(text(d, "status").parse::<u16>(), Ok(100..=599))
            {
                return Err(err("mock 需要 status 和 body 字符串"));
            }
            r["extra"]["mock"] = d.clone();
            return Ok(d.clone());
        }
        if n == "list_cases" {
            return Ok(r["extra"]["cases"]
                .as_array()
                .cloned()
                .map(V::Array)
                .unwrap_or(json!([])));
        }
        if r["extra"]["cases"].is_null() {
            r["extra"]["cases"] = json!([])
        }
        let cases = r["extra"]["cases"].as_array_mut().ok_or_else(bad)?;
        let pos = cases.iter().position(|x| x["name"] == name);
        if n == "delete_case" {
            cases.remove(pos.ok_or_else(bad)?);
            return Ok(json!({"ok":true}));
        }
        if n == "create_case" {
            if pos.is_some() {
                return Err(bad());
            }
            cases.push(json!({"name":name}))
        }
        let idx = if n == "create_case" {
            cases.len() - 1
        } else {
            pos.ok_or_else(bad)?
        };
        if let Some(map) = d.as_object() {
            for (k, v) in map {
                if !matches!(
                    k.as_str(),
                    "path" | "query" | "headers" | "body" | "bodyType" | "expected" | "asserts"
                ) || if k == "path" {
                    !v.is_object()
                } else {
                    !v.is_string()
                } {
                    return Err(err("不支持的用例字段或类型"));
                }
                cases[idx][k] = v.clone();
            }
        }
        return Ok(cases[idx].clone());
    }
    let model = n.contains("_model") || n == "validate_schema";
    let kind = if model {
        "数据模型"
    } else if a["type"] == "Markdown" {
        "Markdown"
    } else {
        "组件库"
    };
    if n == "get_model_references" {
        return spec::references(db, cfg, m, name);
    }
    let items = cfg["resources"].as_array().unwrap();
    let pos = items
        .iter()
        .position(|x| x["module"] == m && x["name"] == name && x["kind"] == kind);
    if matches!(n, "list_models" | "list_components") {
        return Ok(V::Array(
            items
                .iter()
                .filter(|x| x["module"] == m && (x["kind"] == "数据模型") == model)
                .map(|r| {
                    let mut r = r.clone();
                    r.as_object_mut().unwrap().remove("baseline");
                    r
                })
                .collect(),
        ));
    }
    if matches!(n, "validate_schema" | "get_model") {
        let s = if let Some(schema) = a.get("schema") {
            schema.clone()
        } else {
            serde_json::from_str(text(&items[pos.ok_or_else(bad)?], "content"))?
        };
        return if n == "get_model" {
            Ok(json!({"module":m,"name":name,"schema":s}))
        } else {
            spec::validate_model(cfg, m, &s, a.get("instance"))
        };
    }
    if n.starts_with("delete_") {
        if model {
            let links = spec::references(db, cfg, m, name)?;
            if links["requests"] != json!([]) || links["components"] != json!([]) {
                return Err(err("模型仍被引用，请先解除引用"));
            }
        }
        cfg["resources"]
            .as_array_mut()
            .unwrap()
            .remove(pos.ok_or_else(bad)?);
    } else {
        let mut x = json!({"module":m,"kind":kind,"name":name});
        if model {
            if (n == "create_model") == pos.is_some() {
                return Err(bad());
            }
            if !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            {
                return Err(err("OpenAPI 模型名只支持字母、数字、点、下划线和短横线"));
            }
            x["content"] = json!(serde_json::to_string_pretty(&a["schema"])?);
        } else {
            if !matches!(
                text(a, "type"),
                "请求头" | "Query 参数" | "请求体" | "响应示例" | "Markdown"
            ) {
                return Err(err("组件类型无效"));
            }
            x["type"] = a["type"].clone();
            x["content"] = a["content"].clone();
        }
        ensure_module(cfg, m);
        let items = cfg["resources"].as_array_mut().unwrap();
        if let Some(i) = pos {
            items[i] = x
        } else {
            items.push(x)
        }
        if model {
            spec::validate_model(cfg, m, &a["schema"], None)?;
        }
    }
    if model {
        spec::refresh(db, cfg, m)?
    }
    Ok(json!({"module":m,"name":name}))
}
pub fn run_case(mut r: V, name: &str, cfg: &V) -> io::Result<V> {
    let c = r["extra"]["cases"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|x| x["name"] == name)
        .cloned()
        .ok_or_else(|| err("用例不存在"))?;
    for k in ["body", "headers"] {
        if c[k].is_string() {
            r[k] = c[k].clone()
        }
    }
    for k in ["path", "bodyType", "expected", "asserts"] {
        if c.get(k).is_some() {
            r["extra"][k] = c[k].clone()
        }
    }
    if let Some(q) = c["query"].as_str() {
        let p = text(&r, "url").split('?').next().unwrap();
        r["url"] = json!(if q.is_empty() {
            p.to_owned()
        } else {
            format!("{p}?{q}")
        })
    }
    let req = resolve_agent(r, cfg)?;
    let assertions = text(&req["extra"], "asserts")
        .lines()
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            s.split_once('=')
                .filter(|(k, _)| !k.trim().is_empty())
                .ok_or_else(|| err("断言需要 path=value"))
        })
        .collect::<io::Result<Vec<_>>>()?;
    let mut out = http(&req)?;
    let mut failures = vec![];
    let expected = req["extra"]["expected"].as_str().unwrap_or("200");
    if out["status"] != expected {
        failures.push(format!("预期 HTTP {expected}"))
    }
    let body = serde_json::from_str::<V>(text(&out, "body")).unwrap_or(V::Null);
    for (k, v) in assertions {
        let got = k.trim().split('.').try_fold(&body, |x, key| {
            if x.is_array() {
                x.get(key.parse::<usize>().ok()?)
            } else {
                x.get(key)
            }
        });
        if !got.is_some_and(|g| {
            g.as_str().map_or_else(
                || serde_json::to_string(g).is_ok_and(|json| json == v.trim()),
                |s| s == v.trim(),
            )
        }) {
            failures.push(format!("断言失败 {k}"))
        }
    }
    out["passed"] = json!(failures.is_empty());
    out["failures"] = json!(failures);
    Ok(out)
}

// Required fields are listed separately. Object and free-form JSON inputs are annotated in the catalog.
pub const TOOLS: &[(&str, &str, &str, &str)] = &[
    ("list_models", "列出模块的 JSON Schema 模型", "module", ""),
    (
        "get_model",
        "读取模型及完整 JSON Schema",
        "module name",
        "name",
    ),
    (
        "create_model",
        "创建独立模型，schema 为 JSON Schema 对象",
        "module name schema",
        "name schema",
    ),
    (
        "update_model",
        "更新模型，刷新引用该模型的自动示例，保留手工值",
        "module name schema",
        "name schema",
    ),
    ("delete_model", "删除未被引用的模型", "module name", "name"),
    (
        "get_model_references",
        "查询直接和间接引用，包括模型和接口",
        "module name",
        "name",
    ),
    (
        "validate_schema",
        "按模型名或 schema 校验，可选 instance 为待验证的 JSON",
        "module name schema instance",
        "",
    ),
    ("list_modules", "列出模块", "", ""),
    ("create_module", "新建模块", "name", "name"),
    (
        "update_module",
        "重命名模块并迁移目录、模型和接口",
        "name newName",
        "name newName",
    ),
    ("delete_module", "删除空模块", "name", "name"),
    ("list_folders", "列出模块目录", "module", ""),
    (
        "create_folder",
        "新建目录，子目录使用 /",
        "module name",
        "name",
    ),
    (
        "move_folder",
        "移动目录及子目录，newName 为完整目标路径",
        "module name newName",
        "name newName",
    ),
    ("delete_folder", "删除空目录", "module name", "name"),
    ("list_components", "列出模块组件和 Markdown", "module", ""),
    (
        "save_component",
        "新建或更新组件。type 为 请求头、Query 参数、请求体、响应示例、Markdown",
        "module name type content",
        "name type content",
    ),
    (
        "delete_component",
        "删除组件。Markdown 指定 type=Markdown",
        "module name type",
        "name",
    ),
    (
        "list_environments",
        "列出环境、前置地址及变量名，隐藏变量值",
        "",
        "",
    ),
    (
        "save_environment",
        "保存环境，vars 为字符串键值对象，增量合并",
        "name base vars",
        "name base",
    ),
    (
        "select_environment",
        "切换当前环境，影响后续相对路径发送",
        "name",
        "name",
    ),
    (
        "set_variable",
        "设置指定环境中的变量",
        "name key value",
        "name key value",
    ),
    ("delete_environment", "删除未选中的环境", "name", "name"),
    ("list_cases", "列出指定接口的用例", "id", "id"),
    (
        "create_case",
        "创建用例。data 可含 query、path、headers、body、bodyType、expected、asserts",
        "id name data",
        "id name",
    ),
    (
        "update_case",
        "更新指定接口用例。仅覆盖 data 中指定的字段",
        "id name data",
        "id name data",
    ),
    ("delete_case", "删除用例", "id name", "id name"),
    (
        "run_case",
        "向目标服务器发送请求，并检查状态码和 JSON 断言",
        "id name",
        "id name",
    ),
    ("get_mock", "读取接口本地模拟响应", "id", "id"),
    (
        "save_mock",
        "保存本地模拟响应，data 包含 status、body、headers 字符串",
        "id data",
        "id data",
    ),
    (
        "validate_openapi",
        "离线校验 OpenAPI 3.1 JSON、模型及内部引用",
        "document",
        "document",
    ),
    (
        "preview_changes",
        "预览 OpenAPI 3.1 增量变更，不写入。返回 previewId",
        "module document",
        "document",
    ),
    (
        "sync_openapi",
        "先预览变更，再用 apply_changes 提交，不删除缺失项",
        "module document",
        "document",
    ),
    (
        "apply_changes",
        "应用最近一次预览，工作区变化后需重新预览",
        "previewId",
        "previewId",
    ),
    (
        "import_openapi",
        "导入全新模块或未冲突定义。已有接口请使用增量预览",
        "module document",
        "document",
    ),
    (
        "export_openapi",
        "按模块导出 OpenAPI 3.1 JSON 文档",
        "module",
        "",
    ),
];
#[cfg(test)]
#[path = "core_tests.rs"]
mod tests;
