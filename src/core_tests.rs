use super::*;
fn fixture() -> V {
    json!({"openapi":"3.1.0","info":{"title":"Java Demo","version":"1.0"},"components":{"schemas":{
 "UserDTO":{"type":"object","required":["name"],"properties":{"name":{"type":"string","minLength":2,"example":"Alice"}}},
 "Result":{"type":"object","properties":{"data":{"$ref":"#/components/schemas/UserDTO"}}}
 },"securitySchemes":{"token":{"type":"http","scheme":"bearer"}}},
 "paths":{"/users/{id}":{"post":{"operationId":"saveUser","summary":"创建用户","tags":["用户"],"parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"integer","example":42}}],
 "requestBody":{"required":true,"content":{"application/json":{"schema":{"$ref":"#/components/schemas/UserDTO"}}}},
 "responses":{"200":{"description":"ok","content":{"application/json":{"schema":{"$ref":"#/components/schemas/Result"}}}},"400":{"description":"属性错误"}}}}}})
}
fn with_store(test: impl FnOnce(&mut Store)) {
    let dir = std::env::temp_dir().join(token());
    fs::create_dir_all(&dir).unwrap();
    let mut s = Store::load(&dir).unwrap();
    test(&mut s);
    drop(s);
    fs::remove_dir_all(dir).unwrap()
}
fn all(s: &Store) -> Vec<V> {
    sql::rows(&s.conn, &s.project_id, None).unwrap()
}
#[test]
fn preview_roundtrip_and_manual_edits() {
    with_store(|s| {
        let mut doc = fixture();
        let report = s
            .execute("preview_changes", &json!({"document":doc}))
            .unwrap();
        assert!(all(s).is_empty());
        s.execute("apply_changes", &report).unwrap();
        assert!(s.execute("apply_changes", &report).is_err());
        let id = all(s)[0]["id"].clone();
        assert_eq!(all(s)[0]["extra"]["path"]["id"], "42");
        assert!(text(&all(s)[0], "body").contains("Alice"));
        assert_eq!(
            s.execute("export_openapi", &json!({})).unwrap()["paths"],
            doc["paths"]
        );
        let loaded = Store::load(&s.dir).unwrap();
        assert_eq!(all(s), all(&loaded));
        let links = s
            .execute("get_model_references", &json!({"name":"UserDTO"}))
            .unwrap();
        assert_eq!(links["requests"][0]["id"], id);
        assert_eq!(links["components"][0], "#/components/schemas/Result");
        assert!(
            s.execute("delete_model", &json!({"name":"UserDTO"}))
                .is_err()
        );
        assert_eq!(
            s.execute(
                "validate_schema",
                &json!({"name":"Result","instance":{"data":{"name":"A"}}})
            )
            .unwrap()["valid"],
            false
        );
        let report = s.execute("sync_openapi", &json!({"document":doc})).unwrap();
        s.execute(
            "update_request",
            &json!({"id":id,"body":"manual","headers":"X-Test: 1"}),
        )
        .unwrap();
        assert!(s.execute("apply_changes", &report).is_err());
        doc["components"]["schemas"]["UserDTO"]["properties"]["name"]["example"] = json!("Bob");
        let report = s
            .execute("preview_changes", &json!({"document":doc}))
            .unwrap();
        s.execute("apply_changes", &report).unwrap();
        assert_eq!(all(s)[0]["body"], "manual");
        assert_eq!(all(s)[0]["id"], id);
        assert_eq!(all(s).len(), 1);
        assert!(text(&all(s)[0]["extra"], "example").contains("Bob"));
        assert_eq!(all(s)[0]["headers"], "X-Test: 1");
    })
}
#[test]
fn invalid_references_do_not_commit() {
    with_store(|s| {
        let mut doc = fixture();
        doc["components"]["schemas"]
            .as_object_mut()
            .unwrap()
            .remove("UserDTO");
        assert!(
            s.execute("import_openapi", &json!({"document":doc}))
                .is_err()
        );
        assert!(all(s).is_empty());
        assert!(
            s.execute(
                "create_model",
                &json!({"name":"Broken","schema":{"type":"wrong"}})
            )
            .is_err()
        );
        assert!(
            s.execute(
                "create_model",
                &json!({"name":"Broken","schema":{"$ref":"file:///invalid.json"}})
            )
            .is_err()
        );
    })
}
#[test]
fn module_folder_environment_case() {
    with_store(|s| {
        s.execute("create_module", &json!({"name":"Java"})).unwrap();
        s.execute("create_folder", &json!({"module":"Java","name":"A/B"}))
            .unwrap();
        let id = s
            .execute(
                "create_request",
                &json!({"name":"test","url":"/test","extra":{"module":"Java"},"group":"A/B"}),
            )
            .unwrap()["id"]
            .clone();
        s.execute(
            "move_folder",
            &json!({"module":"Java","name":"A","newName":"C"}),
        )
        .unwrap();
        assert_eq!(all(s)[0]["group"], "C/B");
        s.execute("update_module", &json!({"name":"Java","newName":"App"}))
            .unwrap();
        assert_eq!(module(&all(s)[0]), "App");
        assert!(s.execute("delete_module", &json!({"name":"App"})).is_err());
        s.execute(
            "create_case",
            &json!({"id":id,"name":"ok","data":{"query":"k=v"}}),
        )
        .unwrap();
        s.execute(
            "update_case",
            &json!({"id":id,"name":"ok","data":{"body":"hi"}}),
        )
        .unwrap();
        assert_eq!(all(s)[0]["extra"]["cases"][0]["query"], "k=v");
        s.execute(
            "save_environment",
            &json!({"name":"test","base":"http://localhost","vars":{"pwd":"no-show"}}),
        )
        .unwrap();
        assert!(
            !s.execute("list_environments", &json!({}))
                .unwrap()
                .to_string()
                .contains("no-show")
        );
    })
}

#[test]
fn legacy_migration_and_read_only_tools() {
    let dir = std::env::temp_dir().join(token());
    fs::create_dir_all(&dir).unwrap();
    let old = dir.join("requests.json");
    let config = dir.join("settings.json");
    let data = json!([{"id":"legacy","method":"GET","url":"/demo","name":"old"}]).to_string();
    fs::write(&old, &data).unwrap();
    fs::write(&config, "{}").unwrap();
    let mut s = Store::load(&dir).unwrap();
    assert_eq!(
        s.execute("list_folders", &json!({"module":"empty"}))
            .unwrap(),
        json!([])
    );
    assert_eq!(sql::revision(&s.conn, &s.project_id).unwrap(), 0);
    s.execute("update_request", &json!({"id":"legacy","name":"new"}))
        .unwrap();
    assert_eq!(fs::read_to_string(&old).unwrap(), data);
    assert_eq!(fs::read_to_string(&config).unwrap(), "{}");
    drop(s);
    assert_eq!(all(&Store::load(&dir).unwrap())[0]["name"], "new");
    fs::remove_dir_all(dir).unwrap()
}

fn isolated(test: impl FnOnce(&Path)) {
    let dir = std::env::temp_dir().join(format!("only-post-test-{}", token()));
    fs::create_dir(&dir).unwrap();
    test(&dir);
    fs::remove_dir_all(dir).unwrap();
}
#[test]
fn empty_or_single_legacy_file() {
    for mode in 0..3 {
        isolated(|dir| {
            if mode == 1 {
                fs::write(
                    dir.join("settings.json"),
                    r#"{"debug":false,"other":{"keep":7}}"#,
                )
                .unwrap()
            }
            if mode == 2 {
                fs::write(
                    dir.join("requests.json"),
                    r#"[{"id":"a","method":"GET","name":"A","url":"/a"}]"#,
                )
                .unwrap()
            }
            let mut store = Store::load(dir).unwrap();
            let ui = store.execute("bootstrap", &json!({})).unwrap();
            assert_eq!(ui["settings"]["env"], "开发环境");
            if mode == 1 {
                assert_eq!(ui["settings"]["debug"], false)
            }
            if mode == 2 {
                assert_eq!(ui["rows"][0]["group"], "默认分组")
            }
            assert_eq!(all(&store).len(), usize::from(mode == 2));
            assert_eq!(sql::revision(&store.conn, &store.project_id).unwrap(), 0)
        })
    }
}
#[test]
fn bad_v2_and_interrupted_import_never_publish_or_fall_back() {
    isolated(|dir| {
        let v2 = dir.join("workspace-v2.json");
        fs::write(dir.join("requests.json"), "[]").unwrap();
        for broken in [
            "{",
            "null",
            r#"{"requests":[]}"#,
            r#"{"settings":{"resources":{}},"requests":[]}"#,
            r#"{"settings":{},"requests":[{"id":"1","name":"n","url":"/","method":"GET"},{"id":"1","name":"n","url":"/","method":"GET"}]}"#,
        ] {
            fs::write(&v2, broken).unwrap();
            let error = Store::load(dir).err().unwrap();
            assert!(error.to_string().contains("workspace-v2.json"));
            assert_eq!(fs::read_to_string(&v2).unwrap(), broken);
            assert!(!dir.join("only-post.db").exists());
        }
        fs::write(dir.join("migration-interrupted.tmp"), "incomplete").unwrap();
        fs::write(
            &v2,
            r#"{"requests":[{"id":"v2","method":"GET","name":"n","url":"/"}],"settings":{}}"#,
        )
        .unwrap();
        assert_eq!(all(&Store::load(dir).unwrap())[0]["id"], "v2");
        fs::write(&v2, "{").unwrap();
        assert_eq!(all(&Store::load(dir).unwrap()).len(), 1)
    })
}
#[test]
fn refuse_corrupt_incomplete_and_future_databases() {
    for mode in 0..4 {
        isolated(|dir| {
            let file = dir.join("only-post.db");
            match mode {
                0 => fs::write(&file, "corrupt database").unwrap(),
                1 => Store::load(dir)
                    .unwrap()
                    .conn
                    .execute_batch("UPDATE state SET complete=0")
                    .unwrap(),
                2 => Store::load(dir)
                    .unwrap()
                    .conn
                    .execute_batch("PRAGMA user_version=999")
                    .unwrap(),
                _ => fs::write(dir.join("only-post.db-wal"), "orphan").unwrap(),
            }
            let before = fs::read(&file).ok();
            assert!(Store::load(dir).is_err());
            assert_eq!(fs::read(&file).ok(), before);
        })
    }
}
#[test]
fn migration_roundtrip_backup_restore_and_resync() {
    isolated(|dir| {
        let mut cfg = defaults(
            json!({"debug":true,"check":false,"folders":["空目录"],"moduleFolders":{"Other":["A/B"]},
            "env":"Test","envs":[{"name":"Test","base":"http://localhost","vars":{"a":"b"}}],
            "connections":[{"type":"MCP","custom":[1,null]}],"history":[{"id":"h","body":"snapshot"}],
            "trash":[{"id":"deleted","name":"trash"}],"_generation":"migrated","unknown":{"deep":[false,3]}}),
        );
        let mut rows = vec![];
        spec::import(&mut rows, &mut cfg, "Java", &fixture(), None).unwrap();
        let id = rows[0]["id"].clone();
        cfg["stars"] = json!([id]);
        rows[0]["body"] = json!("manual");
        rows[0]["headers"] = json!("X-Key: {{a}}");
        rows[0]["extra"]["example"] = json!("edited");
        rows[0]["extra"]["cases"] = json!([{"name":"2","response":{"body":"kept"}},{"name":"1"}]);
        rows[0]["extra"]["mock"] = json!({"status":"201","body":"mock"});
        rows[0]["extra"]["future"] = json!({"data":["unknown"]});
        for i in 0..3 {
            rows.push(json!({"id":format!("other{i}"),"name":"same","group":format!("g{i}"),"method":"POST","url":"/same","body":"{{uuid}}","extra":{"quick":i==2,"module":"Other","bodyType":"Binary","filename":"demo","content":"YQ=="}}))
        }
        let original = json!({"requests":rows,"settings":cfg});
        let file = dir.join("workspace-v2.json");
        fs::write(&file, original.to_string()).unwrap();
        fs::write(dir.join("settings.json"), "invalid older version").unwrap();
        let mut s = Store::load(dir).unwrap();
        assert_eq!(all(&s), rows);
        let index = s.execute("bootstrap", &json!({})).unwrap();
        for key in ["history", "trash", "connections", "unknown", "specs"] {
            assert!(index["settings"].get(key).is_none())
        }
        assert!(index["rows"][0].get("body").is_none());
        assert!(
            index["rows"][0]["extra"]["cases"][0]
                .get("response")
                .is_none()
        );
        let backup = sql::backup(&s.conn, &s.project_id, dir).unwrap();
        let snapshot = fs::read(backup.join("workspace-v2.json")).unwrap();
        assert_eq!(serde_json::from_slice::<V>(&snapshot).unwrap(), original);
        assert!(!backup.join("agent.json").exists());
        let plan = s
            .execute(
                "preview_changes",
                &json!({"module":"Java","document":fixture()}),
            )
            .unwrap();
        s.execute("apply_changes", &plan).unwrap();
        let current = s.execute("get_request", &json!({"id":id})).unwrap();
        for key in ["id", "body", "headers"] {
            assert_eq!(current[key], rows[0][key])
        }
        for key in ["cases", "mock", "example", "future"] {
            assert_eq!(current["extra"][key], rows[0]["extra"][key])
        }
        assert_eq!(
            s.execute(
                "get_model_references",
                &json!({"module":"Java","name":"UserDTO"})
            )
            .unwrap()["requests"][0]["id"],
            id
        );
        s.execute("delete_request", &json!({"id":id})).unwrap();
        assert_eq!(all(&s).len(), 3);
        assert_eq!(fs::read_to_string(file).unwrap(), original.to_string());
        let restored = Store::load(&backup).unwrap();
        assert_eq!(all(&restored), rows);
        let downgrade = dir.join("downgrade");
        fs::create_dir(&downgrade).unwrap();
        fs::write(downgrade.join("workspace-v2.json"), snapshot).unwrap();
        assert_eq!(all(&Store::load(&downgrade).unwrap()), rows)
    })
}
#[test]
fn rollback_batch_and_recycle_never_emit_success() {
    with_store(|s| {
        let mut doc = fixture();
        doc["paths"]["/z"] = json!({"get":{"responses":{"200":{"description":"done"}}}});
        let p = s
            .execute("preview_changes", &json!({"document":doc}))
            .unwrap();
        s.conn.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON requests WHEN NEW.path='/z' BEGIN SELECT RAISE(ABORT,'simulated write failure');END;").unwrap();
        assert!(s.execute("apply_changes", &p).is_err());
        assert!(s.event.is_null() && all(s).is_empty());
        assert_eq!(sql::revision(&s.conn, &s.project_id).unwrap(), 0);
        assert_eq!(s.execute("list_models", &json!({})).unwrap(), json!([]));
        s.conn.execute_batch("DROP TRIGGER fail;CREATE TRIGGER full BEFORE INSERT ON items WHEN NEW.domain='trash' BEGIN SELECT RAISE(ABORT,'simulated full disk');END;").unwrap();
        let r = s
            .execute("create_request", &json!({"name":"A","url":"/"}))
            .unwrap();
        assert!(s.execute("recycle", &r).is_err());
        assert!(s.event.is_null());
        assert_eq!(all(s).len(), 1);
        s.conn.execute_batch("DROP TRIGGER full").unwrap();
        s.execute("recycle", &r).unwrap();
        assert!(all(s).is_empty());
        assert_eq!(
            s.execute("load_domain", &json!({"key":"trash"})).unwrap()[0]["id"],
            r["id"]
        );
    })
}
#[test]
fn revision_guards_previews_and_ui() {
    with_store(|s| {
        let r = s
            .execute("create_request", &json!({"name":"A","url":"/"}))
            .unwrap();
        let rev = s.execute("detail", &r).unwrap()["rev"].clone();
        s.execute("update_request", &json!({"id":r["id"],"name":"agent"}))
            .unwrap();
        assert!(
            s.execute(
                "update_request",
                &json!({"id":r["id"],"name":"draft","expectedRev":rev})
            )
            .is_err()
        );
        assert_eq!(s.execute("get_request", &r).unwrap()["name"], "agent");
        s.execute("create_module", &json!({"name":"new"})).unwrap();
        assert!(
            s.execute("save_settings", &json!({"patch":{"stars":[]}}))
                .is_err()
        );
        let data = json!({"module":"demo","document":fixture()});
        let first = s.execute("sync_openapi", &data).unwrap();
        let next = s.execute("preview_changes", &data).unwrap();
        assert!(s.execute("apply_changes", &first).is_err());
        let mut peer = Store::load(&s.dir).unwrap();
        assert!(peer.execute("apply_changes", &next).is_err());
        peer.execute("push_history", &json!({"name":"new"}))
            .unwrap();
        assert!(s.execute("apply_changes", &next).is_err());
        assert!(s.event.is_null());
    })
}
#[test]
fn snapshots_are_bounded_and_agent_delete_is_permanent() {
    with_store(|s| {
        for i in 0..55 {
            let item = json!({"name":format!("n{i}"),"url":"/test"});
            s.execute("push_history", &item).unwrap();
            let r = s.execute("create_request", &item).unwrap();
            s.execute(if i == 54 { "delete_request" } else { "recycle" }, &r)
                .unwrap();
        }
        for (key, len, name) in [("history", 50, "n54"), ("trash", 30, "n53")] {
            let list = s.execute("load_domain", &json!({"key":key})).unwrap();
            assert_eq!(list.as_array().unwrap().len(), len);
            assert_eq!(list[0]["name"], name)
        }
    })
}

#[test]
fn shared_database_scopes_identical_keys_and_rolls_back_failed_switches() {
    isolated(|dir| {
        let mut app = crate::projects::Projects::load(dir).unwrap();
        let doc = json!({"module":"Java","document":fixture()});
        let same = json!({"id":"duplicate","name":"A","method":"POST","url":"/test","group":"onlyA","extra":{"module":"A-only"}});
        sql::put(&app.store.conn, "default", &same, 0, 0).unwrap();
        app.execute("push_history", &json!({"name":"A"})).unwrap();
        app.execute("import_openapi", &doc).unwrap();
        let first = app
            .execute("export_openapi", &json!({"module":"Java"}))
            .unwrap();
        let plan = app.execute("preview_changes", &doc).unwrap();
        let a = app.execute("bootstrap", &json!({})).unwrap();
        let second = app
            .execute("project_create", &json!({"name":"Second"}))
            .unwrap();
        let id = app.store.project_id.clone();
        assert_eq!(second["rev"], 0);
        assert_eq!(second["rows"], json!([]));
        assert!(app.execute("apply_changes", &plan).is_err());
        assert!(app.store.network("duplicate").is_err());
        assert!(
            !app.execute("list_modules", &json!({}))
                .unwrap()
                .to_string()
                .contains("A-only")
        );
        assert!(
            !app.execute("list_folders", &json!({"module":"A-only"}))
                .unwrap()
                .to_string()
                .contains("onlyA")
        );
        let mut other = same.clone();
        other["name"] = json!("B");
        sql::put(&app.store.conn, &id, &other, 0, 0).unwrap();
        app.execute(
            "update_request",
            &json!({"id":"duplicate","name":"changed B"}),
        )
        .unwrap();
        assert_eq!(
            app.store.network("duplicate").unwrap().0["name"],
            "changed B"
        );
        let mut doc2 = doc.clone();
        doc2["document"]["info"]["title"] = json!("Other API");
        app.execute("import_openapi", &doc2).unwrap();
        app.execute("recycle", &other).unwrap();
        assert!(app.store.network("duplicate").is_err());
        for i in 0..55 {
            app.execute("push_history", &json!({"name":i})).unwrap();
        }
        app.execute("project_open", &json!({"id":"default"}))
            .unwrap();
        assert_eq!(app.store.network("duplicate").unwrap().0, same);
        assert_eq!(
            app.execute("load_domain", &json!({"key":"history"}))
                .unwrap(),
            json!([{"name":"A"}])
        );
        assert_eq!(
            app.execute("load_domain", &json!({"key":"trash"})).unwrap(),
            json!([])
        );
        assert_eq!(
            app.execute("export_openapi", &json!({"module":"Java"}))
                .unwrap(),
            first
        );
        let back = app.execute("bootstrap", &json!({})).unwrap();
        for key in ["rev", "settings", "rows"] {
            assert_eq!(back[key], a[key]);
        }
        assert!(app.execute("apply_changes", &plan).is_err());
        let session = app.session.clone();
        app.store
            .conn
            .execute(
                "DELETE FROM settings WHERE project_id=? AND key='modules'",
                [&id],
            )
            .unwrap();
        for invalid in [id.as_str(), "unknown", "../default"] {
            assert!(app.execute("project_open", &json!({"id":invalid})).is_err());
        }
        assert_eq!(app.session, session);
        assert_eq!(app.store.project_id, "default");
        assert_eq!(
            app.execute("bootstrap", &json!({})).unwrap()["projects"][0]["id"],
            "default"
        );
        assert!(!dir.join("projects.db").exists() && !dir.join("projects").exists());
    });
}

// Minimal legacy fixtures include colliding IDs and settings keys on purpose.
fn old_sqlite_workspace(path: &Path) {
    let c = Connection::open(path).unwrap();
    c.execute_batch(r#"
        PRAGMA user_version=1;
        CREATE TABLE state(singleton,revision,complete);
        INSERT INTO state VALUES(1,17,1);
        CREATE TABLE settings(key,value);
        INSERT INTO settings VALUES ('modules','["默认模块"]'),('moduleFolders','{}'),('folders','[]'),
            ('resources','[]'),('envs','[]'),('specs','{}'),('extension','{"ok":true}');
        CREATE TABLE documents(module,value);
        CREATE TABLE items(domain,pos,module,name,kind,value);
        CREATE TABLE requests(id,pos,revision,module,folder,method,path,operation_id,quick,name,url,flags);
        INSERT INTO requests VALUES('shared',-3,11,'默认模块','A','GET','/test',null,0,'test','/test','{}');
        CREATE TABLE details(id,value);
        INSERT INTO details VALUES('shared','{"id":"shared","method":"GET","name":"test","url":"/test","extra":{"custom":true}}');
    "#).unwrap();
}

#[test]
fn single_legacy_database_needs_no_catalog() {
    isolated(|dir| {
        old_sqlite_workspace(&dir.join(sql::DB));
        let s = Store::load(dir).unwrap();
        assert_eq!(s.project_id, sql::DEFAULT);
        assert_eq!(sql::revision(&s.conn, sql::DEFAULT).unwrap(), 17);
        assert!(all(&s)[0]["extra"]["custom"] == true);
        assert!(!dir.join("projects.db").exists());
    });
}
#[test]
fn upgrade_refuses_partial_import_and_retries_all_projects() {
    isolated(|dir| {
        let root = dir.join(sql::DB);
        old_sqlite_workspace(&root);
        let index = Connection::open(dir.join("projects.db")).unwrap();
        index
            .execute_batch(
                "CREATE TABLE projects(id,name,favorite,visit,opened);
            INSERT INTO projects VALUES('default','Original',1,0,1)",
            )
            .unwrap();
        for n in 1..=12 {
            index
                .execute(
                    "INSERT INTO projects VALUES(?,?,0,?,1)",
                    rusqlite::params![format!("{n:032x}"), format!("name{n}"), n],
                )
                .unwrap();
        }
        drop(index);
        let original = fs::read(&root).unwrap();
        assert!(Store::load(dir).is_err());
        assert_eq!(fs::read(&root).unwrap(), original);
        for n in 1..=12 {
            let path = dir.join("projects").join(format!("{n:032x}"));
            fs::create_dir_all(&path).unwrap();
            fs::copy(&root, path.join(sql::DB)).unwrap();
        }
        let last = format!("{:032x}", 12);
        let path = dir.join("projects").join(&last).join(sql::DB);
        Connection::open(&path)
            .unwrap()
            .execute("DELETE FROM details", [])
            .unwrap();
        let error = Store::load(dir).err().unwrap();
        assert!(error.to_string().contains("请求摘要和详情不匹配"));
        assert_eq!(fs::read(&root).unwrap(), original);
        fs::copy(&root, &path).unwrap();
        let mut app = crate::projects::Projects::load(dir).unwrap();
        assert_eq!(app.store.project_id, last);
        let data = app.execute("bootstrap", &V::Null).unwrap();
        assert_eq!(data["projects"].as_array().unwrap().len(), 13);
        assert_eq!(data["rows"][0]["pos"], -3);
        assert_eq!(data["rows"][0]["rev"], 11);
        assert_eq!(
            sql::read_domain(&app.store.conn, &last, "extension", None).unwrap(),
            Some(json!({"ok":true}))
        );
        app.execute("delete_request", &json!({"id":"shared"}))
            .unwrap();
        assert!(all(&app.store).is_empty());
        app.execute("project_open", &json!({"id":"default"}))
            .unwrap();
        assert_eq!(all(&app.store)[0]["id"], "shared");
        assert_eq!(sql::revision(&app.store.conn, "default").unwrap(), 17);
    });
}

#[test]
fn folder_import_respects_scope_and_repeated_sync() {
    with_store(|s| {
        let mut args = json!({"module":"Java","document":fixture(),"folder":"Demo/API"});
        for _ in 0..2 {
            let preview = s.execute("preview_changes", &args).unwrap();
            s.execute("apply_changes", &preview).unwrap();
            assert_eq!(all(s).len(), 1);
            assert_eq!(all(s)[0]["group"], "Demo/API");
        }
        let original = all(s);
        args["folder"] = json!("Demo/API2");
        assert!(
            s.execute("preview_changes", &args)
                .unwrap_err()
                .to_string()
                .contains("其他目录")
        );
        assert_eq!(all(s), original);
        assert!(s.execute("export_openapi", &args).is_err());
        args["folder"] = json!("Demo");
        let doc = s.execute("export_openapi", &args).unwrap();
        assert!(doc["paths"]["/users/{id}"]["post"].is_object());
        assert!(doc["components"]["schemas"]["UserDTO"].is_object());
    })
}
