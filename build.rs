fn main() {
    println!("cargo:rerun-if-changed=assets/only-post.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        winresource::WindowsResource::new()
            .set_icon("assets/only-post.ico")
            .set("ProductName", "Only Post")
            .set("FileDescription", "Only Post")
            .compile()
            .expect("Could not embed the Only Post icon");
    }
}
