//! Only this local catalog knows about other projects. Each Store and its backups
//! remain self-contained, including the original workspace at the data root.
use super::*;
use core_api::{Store, err, text};
use rusqlite::{Connection, params};
use std::path::PathBuf;
use storage::Sql;

pub struct Projects {
    root: PathBuf,
    catalog: Connection,
    pub store: Store,
    pub id: String,
    pub session: String,
}

fn directory(root: &Path, id: &str) -> io::Result<PathBuf> {
    if id == "default" {
        Ok(root.to_owned())
    } else if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(root.join("projects").join(id))
    } else {
        Err(err("项目编号无效"))
    }
}

fn existing(root: &Path, id: &str) -> io::Result<Store> {
    let path = directory(root, id)?;
    if !path.join(storage::DB).try_exists()? {
        return Err(err(format!(
            "项目数据库缺失，请检查或恢复 {}",
            path.display()
        )));
    }
    Store::load(&path)
}

fn title(c: &Connection, a: &V, except: &str) -> io::Result<String> {
    let name = text(a, "name").trim();
    if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
        return Err(err("请输入 1 至 60 个字符的项目名称"));
    }
    if c.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE name=? COLLATE NOCASE AND id<>?)",
        [name, except],
        |r| r.get::<_, bool>(0),
    )
    .io()?
    {
        return Err(err("项目名称已存在，请换一个名称"));
    }
    Ok(name.to_owned())
}

impl Projects {
    pub fn load(root: &Path) -> io::Result<Self> {
        let catalog = Connection::open(root.join("projects.db")).io()?;
        catalog
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS projects(
            id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            favorite INTEGER NOT NULL DEFAULT 0, visit INTEGER NOT NULL DEFAULT 0,
            opened INTEGER NOT NULL DEFAULT 0)",
            )
            .io()?;
        let id = catalog
            .query_row(
                "SELECT coalesce((SELECT id FROM projects ORDER BY visit DESC LIMIT 1),'')",
                [],
                |r| r.get::<_, String>(0),
            )
            .io()?;
        let (id, store) = if id.is_empty() {
            // Only the first run may initialize or migrate a legacy workspace.
            let store = Store::load(root)?;
            catalog
                .execute(
                    "INSERT INTO projects(id,name) VALUES ('default','默认项目')",
                    [],
                )
                .io()?;
            ("default".to_owned(), store)
        } else {
            (id.clone(), existing(root, &id)?)
        };
        Self::visit(&catalog, &id)?;
        Ok(Self {
            root: root.to_owned(),
            catalog,
            store,
            id,
            session: token(),
        })
    }

    fn visit(c: &Connection, id: &str) -> io::Result<()> {
        let count = c.execute(
            "UPDATE projects SET visit=(SELECT max(visit)+1 FROM projects), opened=unixepoch() WHERE id=?",
            [id],
        ).io()?;
        if count != 1 {
            return Err(err("找不到该项目"));
        }
        Ok(())
    }

    fn list(c: &Connection) -> io::Result<V> {
        let mut q = c
            .prepare("SELECT id,name,favorite,opened FROM projects ORDER BY visit DESC")
            .io()?;
        let rows = q
            .query_map([], |r| {
                Ok(json!({
                    "id":r.get::<_,String>(0)?,
                    "name":r.get::<_,String>(1)?,
                    "favorite":r.get::<_,bool>(2)?,
                    "opened":r.get::<_,i64>(3)?
                }))
            })
            .io()?;
        Ok(V::Array(rows.collect::<rusqlite::Result<_>>().io()?))
    }

    pub fn execute(&mut self, n: &str, a: &V) -> io::Result<V> {
        let id = text(a, "id");
        match n {
            "bootstrap" => {
                let mut data = self.store.execute(n, a)?;
                data["projects"] = Self::list(&self.catalog)?;
                data["session"] = json!(self.session);
                Ok(data)
            }
            "project_rename" | "project_favorite" => {
                let tx = self.catalog.transaction().io()?;
                let count = if n == "project_rename" {
                    let name = title(&tx, a, id)?;
                    tx.execute("UPDATE projects SET name=? WHERE id=?", params![name, id])
                        .io()?
                } else {
                    tx.execute("UPDATE projects SET favorite=NOT favorite WHERE id=?", [id])
                        .io()?
                };
                if count != 1 {
                    return Err(err("找不到该项目"));
                }
                let list = Self::list(&tx)?;
                tx.commit().io()?;
                Ok(list)
            }
            "project_create" | "project_open" => {
                let tx = self.catalog.transaction().io()?;
                let (id, mut next) = if n == "project_create" {
                    let name = title(&tx, a, "")?;
                    let id = token();
                    tx.execute(
                        "INSERT INTO projects(id,name) VALUES (?,?)",
                        params![id, name],
                    )
                    .io()?;
                    let path = directory(&self.root, &id)?;
                    fs::create_dir_all(self.root.join("projects"))?;
                    fs::create_dir(&path)?;
                    (id, Store::load(&path)?)
                } else {
                    if id == self.id {
                        return Err(err("项目已打开"));
                    }
                    (id.to_owned(), existing(&self.root, id)?)
                };
                Self::visit(&tx, &id)?;
                // Keep the current editor, database and authorization intact on failure.
                let mut data = next.execute("bootstrap", &V::Null)?;
                data["projects"] = Self::list(&tx)?;
                let session = token();
                data["session"] = json!(session);
                tx.commit().io()?;
                self.store = next;
                self.id = id;
                self.session = session;
                Ok(data)
            }
            _ => self.store.execute(n, a),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_switch_keeps_workspace_and_never_recreates_missing_data() {
        let root = std::env::temp_dir().join(token());
        fs::create_dir(&root).unwrap();
        let mut app = Projects::load(&root).unwrap();
        app.execute("create_request", &json!({"name":"Original","url":"/one"}))
            .unwrap();
        app.execute("project_create", &json!({"name":"Second"}))
            .unwrap();
        let second = app.id.clone();
        let target = directory(&root, &second).unwrap().join(storage::DB);
        app.execute("project_open", &json!({"id":"default"}))
            .unwrap();
        fs::rename(&target, target.with_extension("saved")).unwrap();
        let session = app.session.clone();
        for id in [second.as_str(), "../default", "unknown"] {
            assert!(app.execute("project_open", &json!({"id":id})).is_err());
        }
        assert!(!target.exists());
        assert_eq!(app.session, session);
        assert_eq!(
            app.execute("list_requests", &V::Null).unwrap()[0]["name"],
            "Original"
        );
        drop(app);
        assert_eq!(Projects::load(&root).unwrap().id, "default");
        fs::remove_dir_all(root).unwrap();
    }
}
