//! Offline OpenAPI 3.1 projection. Keep the original operations, not just their examples.
use super::*;
use core_api::{ensure_module, err, module, text};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

fn refs(v: &V, out: &mut BTreeSet<String>) {
    match v {
        V::Object(o) => {
            for (k, x) in o {
                if k == "$ref" {
                    if let Some(s) = x.as_str() {
                        out.insert(s.to_owned());
                    }
                } else if !matches!(
                    k.as_str(),
                    "example" | "examples" | "default" | "enum" | "const"
                ) {
                    refs(x, out)
                }
            }
        }
        V::Array(a) => {
            for x in a {
                refs(x, out)
            }
        }
        _ => (),
    }
}
fn check_refs(doc: &V, v: &V) -> io::Result<()> {
    let mut all = BTreeSet::new();
    refs(v, &mut all);
    for r in all {
        if !r.starts_with('#') || doc.pointer(&r[1..]).is_none() {
            return Err(err(format!("不支持外部引用或引用不存在: {r}")));
        }
    }
    Ok(())
}
fn check_schema(s: &V) -> io::Result<()> {
    jsonschema::draft202012::meta::validate(s)
        .map_err(|e| err(format!("Schema {}: {e}", e.instance_path)))
}
pub fn validate(doc: &V) -> io::Result<()> {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    let validator = VALIDATOR.get_or_init(|| {
        jsonschema::validator_for(&serde_json::from_str(include_str!("openapi31.json")).unwrap())
            .unwrap()
    });
    validator
        .validate(doc)
        .map_err(|e| err(format!("OpenAPI {}: {e}", e.instance_path)))?;
    check_refs(doc, doc)?;
    if let Some(schemas) = doc["components"]["schemas"].as_object() {
        for (k, s) in schemas {
            check_schema(s).map_err(|e| err(format!("{k}: {e}")))?;
        }
    }
    let mut ids = HashSet::new();
    for (path, entry) in entries(&doc["paths"]) {
        for verb in METHODS {
            if let Some(op) = entry.get(verb) {
                if let Some(id) = op["operationId"].as_str()
                    && !ids.insert(id)
                {
                    return Err(err(format!("重复 operationId: {id}")));
                }
                for obj in parameters(doc, entry, op)
                    .chain(std::iter::once(deref(doc, &op["requestBody"])))
                    .chain(entries(&op["responses"]).map(|(_, r)| deref(doc, r)))
                {
                    if let Some(schema) = obj.get("schema") {
                        check_schema(schema)?
                    }
                    for (_, media) in entries(&obj["content"]) {
                        if let Some(s) = media.get("schema") {
                            check_schema(s)?
                        }
                    }
                }
                for segment in path.split('{').skip(1) {
                    let name = segment.split('}').next().unwrap();
                    if !parameters(doc, entry, op)
                        .any(|p| p["name"] == name && p["in"] == "path" && p["required"] == true)
                    {
                        return Err(err(format!("{path} 缺少必填路径参数 {name}")));
                    }
                }
            }
        }
    }
    Ok(())
}
fn entries(v: &V) -> impl Iterator<Item = (&String, &V)> {
    v.as_object().into_iter().flatten()
}
fn list(v: &V) -> impl Iterator<Item = &V> {
    v.as_array().into_iter().flatten()
}
fn deref<'a>(doc: &'a V, mut v: &'a V) -> &'a V {
    for _ in 0..16 {
        if let Some(x) = v["$ref"]
            .as_str()
            .and_then(|s| s.strip_prefix('#'))
            .and_then(|s| doc.pointer(s))
        {
            v = x
        } else {
            break;
        }
    }
    v
}
fn parameters<'a>(doc: &'a V, item: &'a V, op: &'a V) -> impl Iterator<Item = &'a V> {
    list(&item["parameters"])
        .chain(list(&op["parameters"]))
        .map(|p| deref(doc, p))
}
fn example(doc: &V, s: &V, depth: u8, budget: &mut usize) -> V {
    if depth > 12 || *budget == 0 {
        return V::Null;
    }
    *budget -= 1;
    let s = deref(doc, s);
    for k in ["example", "const", "default"] {
        if let Some(v) = s.get(k) {
            return v.clone();
        }
    }
    for k in ["examples", "enum"] {
        if let Some(v) = s[k].get(0) {
            return v.clone();
        }
    }
    for k in ["oneOf", "anyOf"] {
        if let Some(v) = s[k].get(0) {
            return example(doc, v, depth + 1, budget);
        }
    }
    if s.get("allOf").is_some() {
        let mut out = json!({});
        for sub in list(&s["allOf"]) {
            if let V::Object(x) = example(doc, sub, depth + 1, budget) {
                out.as_object_mut().unwrap().extend(x)
            }
        }
        return out;
    }
    if s["properties"].is_object() || s["type"] == "object" {
        let mut out = json!({});
        for (k, v) in entries(&s["properties"]) {
            if *budget == 0 {
                break;
            }
            out[k] = example(doc, v, depth + 1, budget)
        }
        return out;
    }
    match text(s, "type") {
        "array" => json!([example(doc, &s["items"], depth + 1, budget)]),
        "integer" | "number" => s.get("minimum").cloned().unwrap_or(json!(0)),
        "boolean" => json!(false),
        _ => json!(""),
    }
}
fn sample(doc: &V, media: &V) -> V {
    if let Some(v) = media.get("example") {
        return v.clone();
    }
    if let Some((_, ex)) = entries(&media["examples"]).next() {
        return deref(doc, ex)["value"].clone();
    }
    example(doc, &media["schema"], 0, &mut 2500)
}
fn string(v: &V) -> String {
    v.as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}
fn pretty(v: &V) -> String {
    serde_json::to_string_pretty(v).unwrap()
}
const METHODS: [&str; 7] = ["get", "post", "put", "delete", "patch", "head", "options"];
pub fn path(r: &V) -> String {
    let u = text(r, "url").split('?').next().unwrap();
    if let Ok(url) = url::Url::parse(u) {
        return url.path().replace("%7B", "{").replace("%7D", "}");
    }
    let u = if let Some(rest) = u.strip_prefix("{{") {
        rest.split_once("}}").map(|(_, s)| s).unwrap_or(u)
    } else {
        u
    };
    format!("/{}", u.trim_start_matches('/'))
}
fn generate(doc: &V, m: &str, p: &str, verb: &str, op: &V) -> V {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    let mut headers = vec![];
    let mut params = json!({});
    let mut paths = json!({});
    let mut cookies = vec![];
    let mut seen = HashSet::new();
    let item = &doc["paths"][p];
    let mut parameters = parameters(doc, item, op).collect::<Vec<_>>();
    parameters.reverse();
    for par in parameters {
        let k = text(par, "name");
        let location = text(par, "in");
        if !seen.insert((k, location)) {
            continue;
        }
        let val = string(&sample(doc, par));
        let label = match location {
            "path" => {
                paths[k] = json!(val);
                "Path"
            }
            "query" => {
                query.append_pair(k, &val);
                "Query"
            }
            "header" => {
                headers.push(format!("{k}: {val}"));
                "Header"
            }
            "cookie" => {
                cookies.push(format!("{k}={val}"));
                "Cookie"
            }
            _ => continue,
        };
        params[format!("{label}:{k}")] = json!({"desc":text(par,"description"),"type":text(&par["schema"],"type"),"required":par["required"]==true})
    }
    if !cookies.is_empty() {
        headers.push(format!("Cookie: {}", cookies.join("; ")))
    }
    let qs = query.finish();
    let url = if qs.is_empty() {
        p.to_owned()
    } else {
        format!("{p}?{qs}")
    };
    let content = &deref(doc, &op["requestBody"])["content"];
    let mut body = String::new();
    let mut kind = "none";
    if let Some((mime, media)) = entries(content)
        .find(|(k, _)| k.as_str() == "application/json")
        .or_else(|| entries(content).next())
    {
        headers.push(format!("Content-Type: {mime}"));
        let v = sample(doc, media);
        kind = match mime.as_str() {
            "application/x-www-form-urlencoded" => "x-www-form-urlencoded",
            "multipart/form-data" => "form-data",
            "application/xml" | "text/xml" => "XML",
            s if s.ends_with("json") => "JSON",
            _ => "Text",
        };
        body = match kind {
            "JSON" => pretty(&v),
            "form-data" => json!(
                entries(&v)
                    .map(|(k, x)| json!({"key":k,"value":string(x)}))
                    .collect::<Vec<_>>()
            )
            .to_string(),
            "x-www-form-urlencoded" => {
                let mut q = url::form_urlencoded::Serializer::new(String::new());
                for (k, x) in entries(&v) {
                    q.append_pair(k, &string(x));
                }
                q.finish()
            }
            _ => string(&v),
        };
    }
    let status = entries(&op["responses"])
        .map(|(k, _)| k.as_str())
        .find(|s| s.starts_with('2') && s.parse::<u16>().is_ok())
        .unwrap_or("200");
    let media = &deref(doc, &op["responses"][status])["content"]["application/json"];
    let result = if media.is_object() {
        pretty(&sample(doc, media))
    } else {
        String::new()
    };
    let name = op["summary"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or(op["operationId"].as_str())
        .unwrap_or(p);
    json!({"name":name,"group":op["tags"][0].as_str().unwrap_or("默认分组"),"method":verb.to_uppercase(),"url":url,"headers":headers.join("\n"),"body":body,"extra":{"module":m,"description":text(op,"description"),"tags":list(&op["tags"]).filter_map(V::as_str).collect::<Vec<_>>().join(","),"bodyType":kind,"path":paths,"params":params,"expected":status,"example":result}})
}
fn reconcile(old: &V, generated: V, op: &V, protected: &mut Vec<String>) -> V {
    let mut r = if old.is_null() {
        generated.clone()
    } else {
        old.clone()
    };
    if !r["extra"].is_object() {
        r["extra"] = json!({})
    }
    let baseline = &old["extra"]["generated"];
    for key in [
        "name",
        "method",
        "url",
        "group",
        "headers",
        "body",
        "description",
        "tags",
        "bodyType",
        "path",
        "params",
        "expected",
        "example",
    ] {
        let base = if generated.get(key).is_some() {
            ""
        } else {
            "extra"
        };
        let (cur, last, next) = if base.is_empty() {
            (&mut r[key], &baseline[key], &generated[key])
        } else {
            (
                &mut r["extra"][key],
                &baseline["extra"][key],
                &generated["extra"][key],
            )
        };
        let empty = baseline.is_null()
            && (cur == ""
                || cur.as_object().is_some_and(|o| o.is_empty())
                || (key == "bodyType" && old["body"] == ""));
        if empty || cur.is_null() || cur == last || old.is_null() {
            *cur = next.clone()
        } else if cur != next {
            protected.push(key.to_string())
        }
    }
    if old.is_null() {
        r["id"] = json!(token());
        r["extra"]["cases"] = json!([{"name":"默认用例","generated":true}]);
    }
    r["extra"]["operation"] = op.clone();
    r["extra"]["generated"] = generated;
    r
}
fn skeleton(m: &str) -> V {
    json!({"openapi":"3.1.0","info":{"title":m,"version":"1.0.0"},"paths":{},"components":{"schemas":{}}})
}
pub fn document(db: &[V], cfg: &V, m: &str) -> io::Result<V> {
    let mut doc = cfg["specs"].get(m).cloned().unwrap_or_else(|| skeleton(m));
    doc["components"]["schemas"] = json!({});
    for x in list(&cfg["resources"]).filter(|x| x["module"] == m && x["kind"] == "数据模型") {
        let name = text(x, "name");
        doc["components"]["schemas"][name] = serde_json::from_str(text(x, "content"))?;
    }
    let mut used = HashSet::new();
    for r in db
        .iter()
        .filter(|r| module(r) == m && r["extra"]["quick"] != true)
    {
        let p = path(r);
        let verb = text(r, "method").to_lowercase();
        if !used.insert((p.clone(), verb.clone())) {
            return Err(err(format!("同一模块存在重复操作 {verb} {p}")));
        }
        let a = &r["extra"];
        let mut op = a.get("operation").cloned().unwrap_or_else(|| json!({}));
        if !op.is_object() {
            return Err(err("操作必须是对象"));
        }
        if a["generated"]["name"] != r["name"] {
            op["summary"] = r["name"].clone();
        }
        if !text(a, "description").is_empty() || op.get("description").is_some() {
            op["description"] = json!(text(a, "description"))
        }
        if a["generated"]["extra"]["tags"] != a["tags"] && !text(a, "tags").is_empty() {
            op["tags"] = json!(
                text(a, "tags")
                    .split([',', '，'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            )
        }
        if !op["responses"].is_object() {
            let status = a["expected"].as_str().unwrap_or("200");
            op["responses"] = json!({status:{"description":"响应"}});
            if let Ok(v) = serde_json::from_str::<V>(text(a, "example")) {
                op["responses"][status]["content"]["application/json"]["example"] = v
            }
        }
        if a.get("operation").is_none() {
            let mut pars = vec![];
            for field in p.split('{').skip(1) {
                let k = field.split('}').next().unwrap();
                pars.push(json!({"in":"path","name":k,"required":true,"schema":{"type":"string"}}))
            }
            let mut seen = HashSet::new();
            if let Some((_, qs)) = text(r, "url").split_once('?') {
                for (k, _) in url::form_urlencoded::parse(qs.as_bytes()) {
                    if seen.insert(k.to_string()) {
                        pars.push(json!({"in":"query","name":k,"schema":{"type":"string"}}))
                    }
                }
            }
            for (k, v) in entries(&a["params"]) {
                if let Some((loc, name)) = k.split_once(':') {
                    let loc = loc.to_lowercase();
                    if !["path", "query", "header", "cookie"].contains(&loc.as_str()) {
                        continue;
                    }
                    let mut param = json!({"in":loc,"name":name,"required":loc=="path"||v["required"]==true,"description":text(v,"desc"),"schema":{"type":v["type"].as_str().unwrap_or("string")}});
                    if param["schema"]["type"] == "" {
                        param["schema"]["type"] = json!("string")
                    }
                    pars.retain(|p| p["name"] != name || p["in"] != loc);
                    pars.push(param);
                }
            }
            if !pars.is_empty() {
                op["parameters"] = json!(pars)
            }
            if !text(r, "body").is_empty() {
                let mime = text(r, "headers")
                    .lines()
                    .filter_map(|h| h.split_once(':'))
                    .find(|(k, _)| k.eq_ignore_ascii_case("Content-Type"))
                    .map(|(_, v)| v.split(';').next().unwrap().trim())
                    .unwrap_or("application/json");
                op["requestBody"] = json!({"content":{mime:{"schema":{}}}});
            }
        }
        if !doc["paths"][&p].is_null() && !doc["paths"][&p].is_object() {
            return Err(err("无效路径"));
        }
        for field in p.split('{').skip(1) {
            let name = field.split('}').next().unwrap();
            if !parameters(&doc, &doc["paths"][&p], &op)
                .any(|par| par["in"] == "path" && par["name"] == name)
            {
                if op.get("parameters").is_none() {
                    op["parameters"] = json!([])
                }
                op["parameters"]
                    .as_array_mut()
                    .ok_or_else(|| err("parameters 应为数组"))?
                    .push(
                        json!({"in":"path","name":name,"required":true,"schema":{"type":"string"}}),
                    );
            }
        }
        doc["paths"][&p][&verb] = op;
    }
    Ok(doc)
}

fn inside(r: &V, folder: &str) -> bool {
    let group = text(r, "group");
    group == folder
        || group
            .strip_prefix(folder)
            .is_some_and(|tail| tail.starts_with('/'))
}

pub fn subset(db: &mut Vec<V>, cfg: &mut V, m: &str, args: &V) -> io::Result<V> {
    db.retain(|row| match args["id"].as_str() {
        Some(id) => row["id"] == id,
        None => args["folder"]
            .as_str()
            .is_some_and(|f| inside(row, f) && row["extra"]["quick"] != true),
    });
    if db.is_empty() {
        return Err(err("没有可导出的已保存接口"));
    }
    let paths: HashSet<_> = db.iter().map(path).collect();
    for row in db.iter_mut() {
        if row["extra"]["quick"] == true {
            row["extra"]["quick"] = json!(false);
        }
    }
    if let Some(meta) = cfg["specs"].get_mut(m) {
        if let Some(obj) = meta.as_object_mut() {
            obj.remove("webhooks");
        }
        if let Some(map) = meta["paths"].as_object_mut() {
            map.retain(|key, item| {
                if let Some(o) = item.as_object_mut() {
                    for verb in METHODS.into_iter().chain(["trace"]) {
                        o.remove(verb);
                    }
                }
                paths.contains(key)
            });
        }
    }
    let mut doc = document(db, cfg, m)?;
    // Follow local component references transitively, including cyclic schemas.
    let mut components = doc["components"].take();
    let mut pending = BTreeSet::new();
    refs(&doc, &mut pending);
    if let Some(schemes) = components.get("securitySchemes") {
        refs(schemes, &mut pending);
    }
    let mut used = HashSet::new();
    while let Some(reference) = pending.pop_first() {
        let Some(rest) = reference.strip_prefix("#/components/") else {
            continue;
        };
        let mut parts = rest.split('/');
        if let (Some(section), Some(key)) = (parts.next(), parts.next()) {
            let key = key.replace("~1", "/").replace("~0", "~");
            if used.insert((section.to_owned(), key.clone())) {
                refs(&components[section][&key], &mut pending);
            }
        }
    }
    if let Some(groups) = components.as_object_mut() {
        for (section, map) in groups {
            if section != "securitySchemes"
                && !section.starts_with("x-")
                && let Some(obj) = map.as_object_mut()
            {
                obj.retain(|k, _| used.contains(&(section.clone(), k.clone())));
            }
        }
    }
    doc["components"] = components;
    Ok(doc)
}

pub fn import(
    db: &mut Vec<V>,
    cfg: &mut V,
    m: &str,
    doc: &V,
    folder: Option<&str>,
) -> io::Result<V> {
    validate(doc)?;
    ensure_module(cfg, m);
    let mut meta = doc.clone();
    if folder.is_some()
        && let Some(prior) = cfg["specs"].get(m)
    {
        for (k, v) in entries(prior) {
            if k != "paths" && k != "components" {
                meta[k] = v.clone();
            }
        }
    }
    let mut changes = vec![];
    let mut conflicts = vec![];
    let mut seen = HashSet::new();
    let resources = cfg["resources"].as_array_mut().unwrap();
    for (name, schema) in entries(&doc["components"]["schemas"]) {
        let content = pretty(schema);
        if let Some(resource) = resources
            .iter_mut()
            .find(|x| x["kind"] == "数据模型" && x["module"] == m && x["name"] == *name)
        {
            let local: V = serde_json::from_str(text(resource, "content"))?;
            if local != *schema {
                if resource["baseline"] != local {
                    conflicts.push(format!("已保留人工模型 {name}"));
                    continue;
                }
                resource["content"] = json!(content);
                changes.push(json!({"action":"update_model","name":name}))
            }
            resource["baseline"] = schema.clone();
        } else {
            resources.push(json!({"kind":"数据模型","name":name,"module":m,"content":content,"baseline":schema}));
            changes.push(json!({"action":"create_model","name":name}))
        }
    }
    meta["components"]["schemas"] = json!({});
    if let Some(prior) = cfg["specs"].get(m) {
        for (section, values) in entries(&prior["components"]) {
            for (key, val) in entries(values) {
                if meta["components"][section].get(key).is_none() {
                    meta["components"][section][key] = val.clone()
                }
            }
        }
        for (p, item) in entries(&prior["paths"]) {
            if meta["paths"].get(p).is_none() {
                meta["paths"][p] = item.clone()
            }
        }
    }
    // Build each matching key once for this module. Ambiguous matches stay visible.
    let mut routes: HashMap<_, Vec<usize>> = HashMap::new();
    let mut operations: HashMap<_, Vec<usize>> = HashMap::new();
    for (index, r) in db
        .iter()
        .enumerate()
        .filter(|(_, r)| module(r) == m && r["extra"]["quick"] != true)
    {
        routes
            .entry((path(r), text(r, "method").to_ascii_lowercase()))
            .or_default()
            .push(index);
        if let Some(id) = r["extra"]["operation"]["operationId"].as_str() {
            operations.entry(id.to_owned()).or_default().push(index);
        }
    }
    let mut effective = doc.clone();
    for x in list(&cfg["resources"]).filter(|x| x["module"] == m && x["kind"] == "数据模型") {
        effective["components"]["schemas"][text(x, "name")] =
            serde_json::from_str(text(x, "content"))?;
    }
    for (p, item) in entries(&doc["paths"]) {
        if item.get("$ref").is_some() {
            conflicts.push(format!("{p} 保留路径引用，不生成独立请求"))
        }
        if item.get("trace").is_some() {
            conflicts.push(format!("TRACE {p} 仅保留定义"))
        }
        for verb in METHODS {
            let Some(op) = item.get(verb) else { continue };
            if !op.is_object() {
                return Err(err("操作必须为对象"));
            }
            meta["paths"][p].as_object_mut().unwrap().remove(verb);
            let mut matches = routes
                .get(&(p.clone(), verb.to_owned()))
                .cloned()
                .unwrap_or_default();
            if let Some(indices) = op["operationId"].as_str().and_then(|id| operations.get(id)) {
                matches.extend(indices);
                matches.sort_unstable();
                matches.dedup();
            }
            if matches.len() > 1 {
                return Err(err(format!("存在多个匹配接口 {verb} {p}")));
            }
            let old = matches.first().map(|i| &db[*i]).unwrap_or(&V::Null);
            if let Some(target) = folder
                && !old.is_null()
                && !inside(old, target)
            {
                return Err(err(format!(
                    "{verb} {p} 已匹配其他目录「{}」中的接口，未执行导入",
                    text(old, "group")
                )));
            }
            let mut protected = vec![];
            let mut new = reconcile(
                old,
                generate(&effective, m, p, verb, op),
                op,
                &mut protected,
            );
            if old["extra"].get("sourceOperation").is_some()
                && old["extra"]["operation"] != old["extra"]["sourceOperation"]
                && old["extra"]["operation"] != *op
            {
                conflicts.push(format!("{verb} {p} 已保留本地编辑的 Operation"));
                new["extra"]["operation"] = old["extra"]["operation"].clone();
            }
            if let Some(target) = folder {
                new["group"] = old.get("group").cloned().unwrap_or_else(|| json!(target));
                protected.retain(|k| k != "group");
            }
            new["extra"]["sourceOperation"] = op.clone();
            if !protected.is_empty() {
                conflicts.push(format!("{verb} {p} 保留人工字段 {}", protected.join(",")))
            }
            if !seen.insert(text(&new, "id").to_owned()) {
                return Err(err("多个操作匹配同一接口"));
            }
            let action = if old.is_null() {
                "create_request"
            } else if old == &new {
                "unchanged"
            } else {
                "update_request"
            };
            changes.push(json!({"action":action,"method":verb,"path":p,"name":new["name"],"protected":protected}));
            if let Some(index) = matches.first() {
                db[*index] = new
            } else {
                db.push(new)
            }
        }
    }
    let retained = db
        .iter()
        .filter(|r| module(r) == m && !seen.contains(text(r, "id")))
        .map(|r| text(r, "name").to_owned())
        .collect::<Vec<_>>();
    cfg["specs"][m] = meta;
    if let Some(target) = folder {
        // A partial import must not regenerate unrelated requests.
        let doc = document(db, cfg, m)?;
        for r in db
            .iter_mut()
            .filter(|r| inside(r, target) && r["extra"]["operation"].is_object())
        {
            let group = r["group"].clone();
            refresh_one(r, &doc, m);
            r["group"] = group;
        }
    } else {
        refresh(db, cfg, m)?;
    }
    let merged = document(db, cfg, m)?;
    validate(&merged)?;
    Ok(json!({"module":m,"changes":changes,"warnings":conflicts,"retained":retained}))
}
pub fn references(db: &[V], cfg: &V, m: &str, name: &str) -> io::Result<V> {
    let doc = document(db, cfg, m)?;
    let mut targets = BTreeSet::from([format!("#/components/schemas/{name}")]);
    let affected = |v: &V, targets: &BTreeSet<String>| {
        let mut links = BTreeSet::new();
        refs(v, &mut links);
        links.iter().any(|x| {
            targets
                .iter()
                .any(|t| x == t || x.starts_with(&format!("{t}/")))
        })
    };
    loop {
        let count = targets.len();
        for (section, map) in entries(&doc["components"]) {
            for (k, v) in entries(map) {
                if affected(v, &targets) {
                    targets.insert(format!("#/components/{section}/{k}"));
                }
            }
        }
        if count == targets.len() {
            break;
        }
    }
    targets.remove(&format!("#/components/schemas/{name}"));
    let related = targets.clone();
    targets.insert(format!("#/components/schemas/{name}"));
    let rows = db
        .iter()
        .filter(|r| {
            module(r) == m
                && (affected(&r["extra"]["operation"], &targets) || r["extra"]["bodyModel"] == name)
        })
        .map(|r| json!({"id":r["id"],"name":r["name"]}))
        .collect::<Vec<_>>();
    Ok(json!({"components":related,"requests":rows}))
}
pub fn refresh(db: &mut [V], cfg: &V, m: &str) -> io::Result<()> {
    let doc = document(db, cfg, m)?;
    check_refs(&doc, &doc)?;
    for r in db
        .iter_mut()
        .filter(|r| module(r) == m && r["extra"]["operation"].is_object())
    {
        refresh_one(r, &doc, m)
    }
    Ok(())
}
fn refresh_one(r: &mut V, doc: &V, m: &str) {
    let op = r["extra"]["operation"].clone();
    let generated = generate(doc, m, &path(r), &text(r, "method").to_lowercase(), &op);
    *r = reconcile(r, generated, &op, &mut vec![]);
}
pub fn validate_model(cfg: &V, m: &str, s: &V, instance: Option<&V>) -> io::Result<V> {
    check_schema(s)?;
    let mut schema = s.clone();
    if schema.is_object() {
        schema["components"] = json!({"schemas":{}});
        for x in list(&cfg["resources"]).filter(|x| x["module"] == m && x["kind"] == "数据模型")
        {
            schema["components"]["schemas"][text(x, "name")] =
                serde_json::from_str(text(x, "content"))?;
        }
    }
    let validator = jsonschema::draft202012::new(&schema).map_err(|e| err(e.to_string()))?;
    let errors = instance
        .map(|v| {
            validator
                .iter_errors(v)
                .take(30)
                .map(|e| json!({"path":e.instance_path.to_string(),"message":e.to_string()}))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(json!({"valid":errors.is_empty(),"errors":errors}))
}
