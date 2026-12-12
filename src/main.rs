#![windows_subsystem = "windows"]
use serde_json::{Value as V, json};
use std::{
    fs,
    io::{self, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    thread,
};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows},
    window::{Icon, WindowBuilder},
};
mod agent;
mod core_api;
mod spec;
use tiny_http::Request;
fn token() -> String {
    let mut b = [0; 16];
    getrandom::fill(&mut b).unwrap();
    format!("{:032x}", u128::from_le_bytes(b))
}
fn http(r: &V) -> io::Result<V> {
    if !matches!(r["url"].as_str(),Some(u) if u.starts_with("http://") || u.starts_with("https://"))
    {
        return Err(io::Error::other("请填写完整的 HTTP(S) 地址"));
    }
    let mut c = Command::new(
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/curl.exe"),
    );
    c.creation_flags(0x08000000).args([
        "-q",
        "-gsS",
        "--proto",
        "=http,https",
        "--max-time",
        &r["extra"]["timeout"]
            .as_u64()
            .unwrap_or(30)
            .clamp(1, 30)
            .to_string(),
        "--max-filesize",
        "4194304",
        "--compressed",
        "--suppress-connect-headers",
    ]);
    if let Some(proxy) = r["extra"]["proxy"].as_str().filter(|p| !p.is_empty()) {
        if !["http://", "https://", "socks5://", "socks5h://"]
            .iter()
            .any(|prefix| proxy.starts_with(prefix))
        {
            return Err(io::Error::other("代理地址无效"));
        }
        c.args(["--proxy", proxy]);
    }
    if r["method"] == "HEAD" {
        c.arg("--head");
    } else {
        c.args(["-i", "-X", r["method"].as_str().unwrap_or("GET")]);
    }

    use base64::{Engine, engine::general_purpose::STANDARD};
    let raw = r["body"].as_str().unwrap_or_default();
    let kind = r["extra"]["bodyType"].as_str().unwrap_or_default();
    let mut content_type = None;
    let binary = |s: &str| {
        STANDARD
            .decode(s.trim())
            .map_err(|_| io::Error::other("Binary 内容必须为 Base64"))
    };
    let bytes = match kind {
        "none" => vec![],
        "Binary" => binary(raw)?,
        "msgpack" => {
            rmp_serde::to_vec_named(&serde_json::from_str::<V>(raw)?).map_err(io::Error::other)?
        }
        "form-data" => {
            let fields: Vec<V> = serde_json::from_str(if raw.is_empty() { "[]" } else { raw })?;
            let boundary = format!("OnlyPost{}", token());
            content_type = Some(format!(
                "Content-Type: multipart/form-data; boundary={boundary}"
            ));
            let mut bytes = Vec::new();
            let quote = |s: &str| {
                s.replace(['\r', '\n'], "")
                    .replace('\\', "\\\\")
                    .replace('"', "%22")
            };
            for field in fields {
                let name = field["key"].as_str().unwrap_or("");
                if field["enabled"] == false || name.is_empty() {
                    continue;
                }
                let value = field["value"].as_str().unwrap_or("");
                write!(
                    &mut bytes,
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"",
                    quote(name)
                )?;
                if let Some(filename) = field["filename"].as_str() {
                    write!(
                        &mut bytes,
                        "; filename=\"{}\"\r\nContent-Type: application/octet-stream\r\n\r\n",
                        quote(filename)
                    )?;
                    bytes.extend(binary(value)?);
                } else {
                    bytes.extend_from_slice(b"\r\n\r\n");
                    bytes.extend_from_slice(value.as_bytes());
                }
                bytes.extend_from_slice(b"\r\n");
            }
            write!(&mut bytes, "--{boundary}--\r\n")?;
            bytes
        }
        _ => raw.as_bytes().to_vec(),
    };
    if let Some(ct) = &content_type {
        c.args(["-H", ct]);
    }

    for h in r["headers"]
        .as_str()
        .unwrap_or_default()
        .lines()
        .filter(|h| !h.trim().is_empty())
    {
        if !h.contains(':') || h.trim_start().starts_with('@') || h.contains('\r') {
            return Err(io::Error::other("请求头格式应为 Key: Value"));
        }
        if content_type.is_some()
            && h.split_once(':')
                .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case("content-type"))
        {
            continue;
        }
        c.args(["-H", h]);
    }

    if !bytes.is_empty() && r["method"] != "HEAD" {
        c.args(["--data-binary", "@-"]);
    }
    let mut p = c
        .args([
            "-w",
            r"\n%{http_code} %{time_total} %{size_download}",
            "--url",
            r["url"].as_str().unwrap(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = p.stdin.take().unwrap();

    thread::spawn(move || {
        let _ = stdin.write_all(&bytes);
    });
    let o = p.wait_with_output()?;
    if !o.status.success() {
        return Err(io::Error::other(
            String::from_utf8_lossy(&o.stderr).to_string(),
        ));
    }
    parse_response(&o.stdout)
}

fn parse_response(stdout: &[u8]) -> io::Result<V> {
    let s = String::from_utf8_lossy(stdout);
    let (raw, stats) = s.rsplit_once('\n').ok_or(io::Error::other("无响应"))?;
    // curl emits informational responses (e.g. 100 Continue) ahead of final headers.
    let mut remaining = raw;
    let (headers, body) = loop {
        let (headers, body) = remaining
            .split_once("\r\n\r\n")
            .or_else(|| remaining.split_once("\n\n"))
            .ok_or_else(|| io::Error::other("响应头格式错误"))?;
        let code = headers
            .split_whitespace()
            .nth(1)
            .and_then(|v| v.parse::<u16>().ok());
        if matches!(code, Some(100 | 102..=199)) && body.starts_with("HTTP/") {
            remaining = body;
        } else {
            break (headers, body);
        }
    };
    let mut parts = stats.split_whitespace();
    Ok(
        json!({"status":parts.next(),"seconds":parts.next(),"size":parts.next(),"headers":headers,"body":body}),
    )
}
fn save_json(path: &Path, value: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, value)?;
    fs::rename(tmp, path)
}

fn settings(path: &Path, operation: &str, args: &V) -> io::Result<V> {
    let obj = match operation {
        "load_settings" => match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => json!({}),
            Err(e) => return Err(e),
        },
        "save_settings" => args.clone(),
        _ => return Err(io::Error::other("未知设置操作")),
    };
    if !obj.is_object() {
        return Err(io::Error::other("设置必须为 JSON 对象"));
    }
    if operation == "save_settings" {
        save_json(path, &serde_json::to_vec(&obj)?)?;
        return Ok(json!({"ok":true}));
    }
    Ok(obj)
}

fn interpolate(input: &str, values: &V, path: bool) -> io::Result<String> {
    let (open, close) = if path { ("{", "}") } else { ("{{", "}}") };
    let mut output = String::new();
    let mut rest = input;
    while let Some((before, after)) = rest.split_once(open) {
        output.push_str(before);
        let Some((key, tail)) = after.split_once(close) else {
            output.push_str(open);
            output.push_str(after);
            rest = "";
            break;
        };
        let value = values.get(key.trim()).and_then(V::as_str);
        match value {
            Some(v) if path && !v.is_empty() => {
                use std::fmt::Write as _;
                for b in v.bytes() {
                    if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
                        output.push(b as char);
                    } else {
                        write!(output, "%{b:02X}").unwrap();
                    }
                }
            }
            Some(v) if !path => output.push_str(v),
            _ => {
                output.push_str(open);
                output.push_str(key);
                output.push_str(close)
            }
        }
        if output.len() > 8 * 1024 * 1024 {
            return Err(io::Error::other("变量替换结果超过 8 MiB"));
        }
        rest = tail;
    }
    output.push_str(rest);
    Ok(output)
}

fn resolve_agent(mut request: V, config: &V) -> io::Result<V> {
    let env = config["envs"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["name"] == config["env"]))
        .unwrap_or(&V::Null);
    let now = time::OffsetDateTime::now_utc();
    let id = token();
    let mut vars = json!({"timestamp":(now.unix_timestamp_nanos()/1_000_000).to_string(),"date":now.date().to_string(),"uuid":format!("{}-{}-4{}-8{}-{}",&id[..8],&id[8..12],&id[13..16],&id[17..20],&id[20..]),"randomInt":(u32::from_str_radix(&id[..8],16).unwrap()%1000000).to_string()});
    if let Some(values) = env["vars"].as_object() {
        vars.as_object_mut().unwrap().extend(values.clone());
    }
    let vars = &vars;
    let mut url = interpolate(request["url"].as_str().unwrap_or_default(), vars, false)?;
    if url.starts_with('/') {
        let base = interpolate(env["base"].as_str().unwrap_or_default(), vars, false)?;
        if base.is_empty() {
            return Err(io::Error::other("相对路径需要先在当前环境设置前置 URL"));
        }
        url = format!("{}{}", base.trim_end_matches('/'), url);
    }
    if url.contains("{{") || url.contains("}}") {
        return Err(io::Error::other("URL 包含未解析的环境变量"));
    }
    url = interpolate(&url, &request["extra"]["path"], true)?;
    if url.contains(['{', '}']) {
        return Err(io::Error::other("URL 包含未填写的路径参数"));
    }
    request["url"] = json!(url);
    for f in ["headers", "body"] {
        request[f] = json!(interpolate(
            request[f].as_str().unwrap_or_default(),
            vars,
            false
        )?);
    }
    Ok(request)
}

fn manage(db: &mut Vec<V>, name: &str, a: &V) -> io::Result<V> {
    let bad = |s: &str| io::Error::other(s.to_owned());
    if name == "list_requests" {
        return Ok(V::Array(db.iter().map(|r|json!({"id":r["id"],"name":r["name"],"group":r["group"],"module":r["extra"]["module"].as_str().unwrap_or("默认模块"),"quick":r["extra"]["quick"]==true,"method":r["method"],"url":r["url"]})).collect()));
    }
    let mut next = db.clone();
    let mut r = if name == "create_request" {
        json!({"id":token(),"name":"","group":"默认分组","method":"GET","url":"","headers":"","body":""})
    } else {
        let i = next
            .iter()
            .position(|r| r["id"] == a["id"])
            .ok_or(bad("接口不存在"))?;
        if name == "get_request" {
            return Ok(next[i].clone());
        }
        if !matches!(name, "delete_request" | "update_request") {
            return Err(bad("未知操作"));
        }
        next.remove(i)
    };
    if name != "delete_request" {
        for f in ["name", "group", "method", "url", "headers", "body"] {
            if let Some(v) = a.get(f) {
                r[f] = json!(v.as_str().ok_or(bad("字段必须是字符串"))?);
            }
        }
        if let Some(extra) = a.get("extra") {
            if !extra.is_object() {
                return Err(bad("extra 必须为 JSON 对象"));
            }
            r["extra"] = extra.clone();
        }
        if !matches!(
            r["method"].as_str().unwrap(),
            "GET" | "PUT" | "POST" | "DELETE" | "PATCH" | "OPTIONS" | "HEAD"
        ) {
            return Err(bad("请求方法无效"));
        }
        let url = r["url"].as_str().unwrap();
        if r["name"].as_str().unwrap().trim().is_empty()
            || !["http://", "https://", "/", "{{"]
                .iter()
                .any(|prefix| url.starts_with(prefix))
        {
            return Err(bad("请填写名称和 HTTP(S) 地址、相对路径或环境变量 URL"));
        }
        next.insert(0, r.clone());
    }

    *db = next;
    Ok(json!({"id":r["id"]}))
}
enum Msg {
    Call(V, Option<Request>),
    Done(V, Option<Request>, V),
}
fn main() {
    let dir = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("OnlyPost");
    fs::create_dir_all(&dir).unwrap();
    let lock = fs::File::create(dir.join("lock")).unwrap();
    if lock.try_lock().is_err() {
        return;
    }
    let mut store = core_api::Store::load(&dir).expect("无法读取本地工作区");
    let el = EventLoopBuilder::<Msg>::with_user_event().build();
    let proxy = el.create_proxy();
    let ui = proxy.clone();
    let net = proxy.clone();
    // Resource ID 1 is shared by Explorer, the caption and the taskbar.
    let icon = |size| Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(size, size))).ok();
    let window = WindowBuilder::new()
        .with_window_icon(icon(32))
        .with_taskbar_icon(icon(64))
        .with_title("Only Post")
        .with_min_inner_size(tao::dpi::LogicalSize::new(840., 570.))
        .with_inner_size(tao::dpi::LogicalSize::new(1280., 760.))
        .build(&el)
        .unwrap();
    let web = wry::WebViewBuilder::new()
        .with_html(
            include_str!("index.html")
                .replace("/*APP_LOGO*/", include_str!("../assets/only-post.svg"))
                .replace("/*APP_CSS*/", include_str!("app.css"))
                .replace("/*SHELL*/", include_str!("shell.css"))
                .replace("/*BODY_CSS*/", include_str!("body.css"))
                .replace("/*RESOURCES_CSS*/", include_str!("resources.css"))
                .replace("/*PROTOCOL_CSS*/", include_str!("protocol.css"))
                .replace("/*RESOURCES_JS*/", include_str!("resources.js"))
                .replace("/*BODY_JS*/", include_str!("body.js"))
                .replace("/*PROTOCOL_JS*/", include_str!("protocol.js"))
                .replace("/*OPENAPI*/", include_str!("openapi.js"))
                .replace("/*WORKSPACE*/", include_str!("workspace.js"))
                .replace("/*APP_JS*/", include_str!("app.js")),
        )
        .with_ipc_handler(move |m| {
            if let Ok(v) = serde_json::from_str(m.body()) {
                let _ = ui.send_event(Msg::Call(v, None));
            }
        })
        .build(&window)
        .unwrap();
    let api = agent::Api::new(dir.join("agent.json"), net);
    let mut enabled = std::env::args().any(|a| a == "--enable-agent");
    api.set_enabled(enabled).unwrap();
    el.run(move |ev, _, flow| {
        let _keep = (&lock, &window);
        *flow = ControlFlow::Wait;
        let (v, s, result) = match ev {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let _ = api.set_enabled(false);
                *flow = ControlFlow::Exit;
                return;
            }
            Event::UserEvent(Msg::Call(v, s)) => {
                let n = v["name"].as_str().unwrap_or("");
                let a = &v["arguments"];
                let res = if s.is_some() && !enabled {
                    Err(io::Error::other("AI 控制未开启"))
                } else if s.is_none() && n == "toggle" {
                    api.set_enabled(!enabled).map(|_| {
                        enabled = !enabled;
                        V::Null
                    })
                } else if s.is_none() && matches!(n, "load_settings" | "save_settings") {
                    store.execute(n,a)
                } else if matches!(n,"send_request"|"run_case") {
                    let req = if s.is_none() && n=="send_request" {
                        Some(a.clone())
                    } else {
                        store.db.iter().find(|r| r["id"] == a["id"]).cloned()
                    };
                    if let Some(r) = req {
                        let tx = proxy.clone();
                        let config_file = store.cfg.clone();let case=if n=="run_case"{Some(core_api::text(a,"name").to_string())}else{None};
                        thread::spawn(move || {
                            let out=if let Some(name)=case{core_api::run_case(r,&name,&config_file)}else if s.is_some(){resolve_agent(r,&config_file).and_then(|req|http(&req))}else{http(&r)}
                                .unwrap_or_else(|e| json!({"error":e.to_string()}));
                            let _ = tx.send_event(Msg::Done(v, s, out));
                        });
                        return;
                    } else {
                        Err(io::Error::other("接口不存在"))
                    }
                } else {
                    store.execute(n,a)
                };
                (v, s, res.unwrap_or_else(|e| json!({"error":e.to_string()})))
            }
            Event::UserEvent(Msg::Done(v, s, out)) => (v, s, out),
            _ => return,
        };
        let ai = s.is_some();
        if let Some(request) = s {
            let reply = result.clone();
            thread::spawn(move || agent::finish(request, reply));
        }
        if ai && !enabled {
            return;
        }
        let data = json!({
        "name": v["name"],
        "ticket": v["ticket"],
        "id": v["arguments"]["id"],
        "result": result,
        "db": store.db,
        "workspace": if v["name"]=="save_settings"||core_api::TOOLS.iter().any(|t|v["name"]==t.0){Some(&store.cfg)}else{None},
        "ai": ai,
        "enabled": enabled
        });
        // Parse as JSON so arbitrary keys such as __proto__ stay plain data.
        let encoded = V::String(data.to_string());
        let _ = web.evaluate_script(&format!("receive(JSON.parse({encoded}))"));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn response_with_interim_headers_and_multiline_body() {
        let parsed=parse_response(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nX-Test: ok\r\n\r\na\r\n\r\nb\n200 0.125 6").unwrap();
        assert_eq!(parsed["headers"], "HTTP/1.1 200 OK\r\nX-Test: ok");
        assert_eq!(parsed["body"], "a\r\n\r\nb");
        assert_eq!(parsed["status"], "200");
        assert_eq!(
            parse_response(b"HTTP/2 204\n\n\n204 0.125 0").unwrap()["body"],
            ""
        );
    }
    #[test]
    fn agent_substitution() {
        let config = json!({"env":"开发","envs":[{"name":"开发","base":"http://localhost:8080/api/","vars":{"user":"a","host":"https://example.org"}}]});
        let r = json!({"url":"/users/{id}?user={{user}}","extra":{"path":{"id":"中/+"}},"headers":"X-User: {{ user }}","body":"{\"key\":\"{{user}}\"}"});
        let resolved = resolve_agent(r.clone(), &config).unwrap();
        assert_eq!(
            resolved["url"],
            "http://localhost:8080/api/users/%E4%B8%AD%2F%2B?user=a"
        );
        assert_eq!(resolved["headers"], "X-User: a");
        assert_eq!(resolved["body"], "{\"key\":\"a\"}");
        assert_eq!(
            resolve_agent(json!({"url":"{{host}}/api"}), &config).unwrap()["url"],
            "https://example.org/api"
        );
        assert!(resolve_agent(r, &json!({})).is_err());
        assert!(resolve_agent(json!({"url":"/users/{id}"}), &config).is_err());
        assert!(resolve_agent(json!({"url":"{{missing}}/api"}), &config).is_err());
    }
    #[test]
    fn agent_dynamic_values() {
        let r=resolve_agent(json!({"url":"https://example.org/{{uuid}}","body":"{{uuid}}|{{timestamp}}|{{date}}|{{randomInt}}"}),&json!({})).unwrap();
        let v: Vec<_> = r["body"].as_str().unwrap().split('|').collect();
        assert_eq!(v[0].len(), 36);
        assert!(r["url"].as_str().unwrap().ends_with(v[0]));
        assert!(v[1].parse::<i64>().is_ok());
        assert_eq!(v[2].len(), 10);
        assert!(v[3].parse::<u32>().unwrap() < 1000000);
    }
    #[test]
    fn metadata_and_settings_roundtrip() {
        let dir = std::env::temp_dir().join(format!("onlypost-{}", token()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("requests.json");
        let mut db = vec![];
        let extra = json!({"tags":["客户"],"cases":[{"query":{"page":2}}]});
        let created = manage(
            &mut db,
            "create_request",
            &json!({"name":"列表","url":"https://example.org","extra":extra}),
        )
        .unwrap();
        manage(
            &mut db,
            "update_request",
            &json!({"id":created["id"],"name":"用户列表"}),
        )
        .unwrap();
        save_json(&path, &serde_json::to_vec(&db).unwrap()).unwrap();
        db = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            manage(&mut db, "get_request", &created).unwrap()["extra"],
            extra
        );
        assert!(
            manage(
                &mut db,
                "update_request",
                &json!({"id":created["id"],"extra":false})
            )
            .is_err()
        );
        let file = dir.join("settings.json");
        assert_eq!(
            settings(&file, "load_settings", &V::Null).unwrap(),
            json!({})
        );
        settings(&file, "save_settings", &extra).unwrap();
        assert!(settings(&file, "save_settings", &V::Null).is_err());
        assert_eq!(settings(&file, "load_settings", &V::Null).unwrap(), extra);
        fs::remove_file(path).unwrap();
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
