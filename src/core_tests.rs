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
    if s.file.exists() {
        fs::remove_file(&s.file).unwrap()
    }
    fs::remove_dir(dir).unwrap()
}
#[test]
fn preview_roundtrip_and_manual_edits() {
    with_store(|s| {
        let mut doc = fixture();
        let report = s
            .execute("preview_changes", &json!({"document":doc}))
            .unwrap();
        assert!(s.db.is_empty() && !s.file.exists());
        s.execute("apply_changes", &report).unwrap();
        assert!(s.execute("apply_changes", &report).is_err());
        let id = s.db[0]["id"].clone();
        assert_eq!(s.db[0]["extra"]["path"]["id"], "42");
        assert!(text(&s.db[0], "body").contains("Alice"));
        assert_eq!(
            s.execute("export_openapi", &json!({})).unwrap()["paths"],
            doc["paths"]
        );
        let loaded = Store::load(s.file.parent().unwrap()).unwrap();
        assert_eq!(s.db, loaded.db);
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
        assert_eq!(s.db[0]["body"], "manual");
        assert_eq!(s.db[0]["id"], id);
        assert_eq!(s.db.len(), 1);
        assert!(text(&s.db[0]["extra"], "example").contains("Bob"));
        assert_eq!(s.db[0]["headers"], "X-Test: 1");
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
        assert!(s.db.is_empty() && !s.file.exists());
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
        assert_eq!(s.db[0]["group"], "C/B");
        s.execute("update_module", &json!({"name":"Java","newName":"App"}))
            .unwrap();
        assert_eq!(module(&s.db[0]), "App");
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
        assert_eq!(s.db[0]["extra"]["cases"][0]["query"], "k=v");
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
    assert!(!s.file.exists());
    s.execute("update_request", &json!({"id":"legacy","name":"new"}))
        .unwrap();
    assert_eq!(fs::read_to_string(&old).unwrap(), data);
    assert_eq!(fs::read_to_string(&config).unwrap(), "{}");
    assert_eq!(Store::load(&dir).unwrap().db[0]["name"], "new");
    for file in [old, config, s.file] {
        fs::remove_file(file).unwrap()
    }
    fs::remove_dir(dir).unwrap()
}
