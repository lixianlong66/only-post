//! Project directory and editor share a single connection. Publish the new
//! project ID and session only after its bootstrap and visit have committed.
use super::*;
use core_api::{Store, err, text};
use rusqlite::{Connection, params};
use storage::Sql;

pub struct Projects {
    pub store: Store,
    pub session: String,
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
        let store = Store::load(root)?;
        Self::visit(&store.conn, &store.project_id)?;
        Ok(Self {
            store,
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
                data["projects"] = Self::list(&self.store.conn)?;
                data["session"] = json!(self.session);
                Ok(data)
            }
            "project_rename" | "project_favorite" => {
                let tx = self.store.conn.transaction().io()?;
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
                let tx = self.store.conn.transaction().io()?;
                let id = if n == "project_create" {
                    let name = title(&tx, a, "")?;
                    let id = token();
                    tx.execute(
                        "INSERT INTO projects(id,name) VALUES (?,?)",
                        params![id, name],
                    )
                    .io()?;
                    storage::initialize(&tx, &id)?;
                    id
                } else {
                    if id == self.store.project_id {
                        return Err(err("项目已打开"));
                    }
                    id.to_owned()
                };
                Self::visit(&tx, &id)?;
                storage::check_project(&tx, &id)?;
                let mut data = Store::bootstrap(&tx, &id)?;
                data["projects"] = Self::list(&tx)?;
                let session = token();
                data["session"] = json!(session);
                tx.commit().io()?;
                self.store.activate(id);
                self.session = session;
                Ok(data)
            }
            _ => self.store.execute(n, a),
        }
    }
}
