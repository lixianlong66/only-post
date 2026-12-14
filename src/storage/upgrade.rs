//! One-time import of the 0.2 single workspace and 0.3 project directory.
//! Only the final SQLite backup transaction modifies the live database.
use super::*;
use rusqlite::OpenFlags;

const CATALOG: &str = "projects.db";

fn source(path: &Path) -> io::Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| err(format!("无法读取旧库 {}：{e}", path.display())))
}

// An empty catalog can be left by a failed first launch of 0.3.
pub(super) fn check_missing_root(dir: &Path) -> io::Result<()> {
    let path = dir.join(CATALOG);
    if (path.try_exists()?
        && source(&path)?
            .query_row("SELECT EXISTS(SELECT 1 FROM projects)", [], |r| {
                r.get::<_, bool>(0)
            })
            .io()?)
        || dir.join("projects").try_exists()?
    {
        return Err(err("缺少原工作区 only-post.db，请恢复完整的旧版数据目录"));
    }
    Ok(())
}

fn snapshot(c: &Connection, path: &Path) -> io::Result<()> {
    c.backup(rusqlite::MAIN_DB, path, None).io()?;
    let copy = Connection::open(path).io()?;
    copy.execute_batch("PRAGMA journal_mode=DELETE;").io()?;
    verify(&copy)
}

fn attach(c: &Connection, path: &Path) -> io::Result<()> {
    c.execute(
        "ATTACH DATABASE ? AS legacy",
        [path.to_str().ok_or_else(|| err("旧库路径无效"))?],
    )
    .io()?;
    Ok(())
}

fn catalog(dir: &Path, backup: &Path, stage: &Connection) -> io::Result<Vec<String>> {
    let path = dir.join(CATALOG);
    if path.try_exists()? {
        let copy = backup.join(CATALOG);
        snapshot(&source(&path)?, &copy)?;
        attach(stage, &copy)?;
        stage
            .execute_batch(
                "INSERT INTO projects(id,name,favorite,visit,opened)
            SELECT id,name,favorite,visit,opened FROM legacy.projects;
            DETACH DATABASE legacy;",
            )
            .io()?;
    }
    let mut ids = stage
        .prepare("SELECT id FROM projects ORDER BY id")
        .io()?
        .query_map([], |r| r.get::<_, String>(0))
        .io()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .io()?;
    if ids.is_empty() {
        stage
            .execute(
                "INSERT INTO projects(id,name) VALUES(?, '默认项目')",
                [DEFAULT],
            )
            .io()?;
        ids.push(DEFAULT.into());
    }
    if !ids.iter().any(|id| id == DEFAULT)
        || ids.iter().any(|id| {
            id != DEFAULT && (id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()))
        })
    {
        return Err(err("projects.db 项目编号无效或缺少默认项目"));
    }
    let folder = dir.join("projects");
    if folder.try_exists()? {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            if entry.path().join(DB).try_exists()?
                && !ids.iter().any(|id| entry.file_name() == id.as_str())
            {
                return Err(err(format!(
                    "projects.db 未登记项目库 {}，请核对原始项目目录",
                    entry.path().display()
                )));
            }
        }
    }
    Ok(ids)
}

fn import(stage: &mut Connection, id: &str, path: &Path) -> io::Result<()> {
    attach(stage, path)?;
    let tx = stage.transaction().io()?;
    let version: i64 = tx
        .query_row("PRAGMA legacy.user_version", [], |r| r.get(0))
        .io()?;
    if version != 1 {
        return Err(err(format!("旧库版本 {version} 不受支持")));
    }
    let count=tx.execute("INSERT INTO state SELECT ?,revision,complete FROM legacy.state WHERE singleton=1 AND complete=1",[id]).io()?;
    if count != 1 {
        return Err(err("旧库迁移未完成"));
    }

    // Only static schema identifiers are interpolated. Copy raw SQL values so
    // unknown fields, negative positions and row revisions survive verbatim.
    for (table, columns) in [
        (
            "requests",
            "id,pos,revision,module,folder,method,path,operation_id,quick,name,url,flags",
        ),
        ("details", "id,value"),
        ("items", "domain,pos,module,name,kind,value"),
        ("settings", "key,value"),
        ("documents", "module,value"),
    ] {
        let inserted = tx
            .execute(
                &format!(
                    "INSERT INTO main.{table}(project_id,{columns})
            SELECT ?,{columns} FROM legacy.{table}"
                ),
                [id],
            )
            .io()?;
        let expected: i64 = tx
            .query_row(&format!("SELECT count(*) FROM legacy.{table}"), [], |r| {
                r.get(0)
            })
            .io()?;
        if inserted as i64 != expected {
            return Err(err(format!("{table} 记录数量不匹配")));
        }
    }
    let broken:bool=tx.query_row("SELECT EXISTS(
        SELECT 1 FROM requests r LEFT JOIN details d USING(project_id,id)
        WHERE r.project_id=? AND (d.value IS NULL OR json_extract(d.value,'$.id') IS NOT r.id OR NOT json_valid(r.flags))
    )", [id],|r|r.get(0)).io()?;
    if broken {
        return Err(err("请求摘要和详情不匹配"));
    }
    check_project(&tx, id)?;
    validate_cfg(&all_settings(&tx, id)?)?;
    tx.commit().io()?;
    stage.execute_batch("DETACH DATABASE legacy").io()
}

pub(super) fn merge(dir: &Path, live: &mut Connection) -> io::Result<()> {
    let key = token();
    let backup = dir.join(format!("before-unified-incomplete-{key}"));
    fs::create_dir(&backup)?;
    let tmp = dir.join(format!("migration-{key}.tmp"));
    let mut stage = Connection::open(&tmp).io()?;
    let size: i64 = live.query_row("PRAGMA page_size", [], |r| r.get(0)).io()?;
    stage.pragma_update(None, "page_size", size).io()?;
    stage
        .execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",
        )
        .io()?;
    stage.execute_batch(SCHEMA).io()?;
    let ids = catalog(dir, &backup, &stage)?;
    for id in &ids {
        let path = if id == DEFAULT {
            let path = backup.join(DB);
            snapshot(live, &path)?;
            path
        } else {
            let relative = Path::new("projects").join(id);
            fs::create_dir_all(backup.join(&relative))?;
            let path = backup.join(&relative).join(DB);
            snapshot(&source(&dir.join(relative).join(DB))?, &path)?;
            path
        };
        import(&mut stage, id, &path).map_err(|e| err(format!("合并项目 {id} 失败：{e}")))?;
    }
    verify(&stage)?;
    stage.close().map_err(|(_, e)| err(e.to_string()))?;
    fs::rename(backup, dir.join(format!("before-unified-{key}")))?;
    // The destination can have a WAL from the previous launch. Restore via
    // SQLite instead of replacing its main file underneath that journal.
    live.restore(
        rusqlite::MAIN_DB,
        &tmp,
        None::<fn(rusqlite::backup::Progress)>,
    )
    .io()?;
    let _ = fs::remove_file(tmp);
    Ok(())
}
