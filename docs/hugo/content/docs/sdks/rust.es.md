+++
title = "Rust SDK"
description = "Añada el SDK de Speedle para Rust y compruebe autorizaciones frente a un Speedle local."
weight = 50
aliases = ["/es/docs/api/sdk-rust/"]
draft = false
toc = true
tocheading = "h2"
tags = ["api", "sdk"]
categories = ["docs"]
bref = "Añada el crate speedle 1.10.0 con cargo add, y luego llame a is_allowed y check frente a un Speedle local."
summary = "Añada el crate speedle 1.10.0 con cargo add, y luego llame a is_allowed y check frente a un Speedle local."
lastmod = 2026-11-07T19:43:15+08:00
+++

El SDK de Rust requiere Rust 1.75 o posterior y admite todas las versiones de Rust publicadas en los últimos tres años. Es asíncrono sobre `tokio` y `reqwest` (rustls); la característica `blocking` añade el cliente bloqueante utilizado a continuación. Crate: [`speedle`](https://crates.io/crates/speedle) 1.10.0 en crates.io. Referencia: [speedle-sdk/rust](https://github.com/teramoby/speedle-sdk/tree/main/rust).

Los ejemplos comprueban la política descrita en la [descripción general de los SDK](/es/docs/sdks/#example-policy).

## Añadir la dependencia

En un nuevo paquete:

```bash
cargo new speedle-example
cd speedle-example
cargo add speedle@1.10.0 --features blocking
```

## Llamar a un Speedle local

Inicie Speedle y cree la política de ejemplo como se describe en la [descripción general de los SDK](/es/docs/sdks/#example-policy). Sustituya `src/main.rs` por:

```rust
use speedle::blocking::Client;
use speedle::{Auth, Backend};

fn main() {
    if let Err(e) = run() {
        eprintln!("Speedle error: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), speedle::Error> {
    let speedle = Client::builder(Backend::Speedle, "http://localhost:6734", Auth::none(), "docs").build()?;

    let allowed = speedle.is_allowed(&"alice".into(), "get", "/docs/public", &[])?;
    println!("alice get /docs/public: allowed={allowed}");

    let d = speedle.check(&"alice".into(), "delete", "/docs/public", &[])?;
    println!("alice delete /docs/public: allowed={} reason={:?}", d.allowed, d.reason);
    Ok(())
}
```

Ejecución:

```bash
cargo run
```

Salida:

```text
alice get /docs/public: allowed=true
alice delete /docs/public: allowed=false reason=NoApplicablePolicies
```


## Gestión de errores

Una solicitud denegada no constituye un error: `is_allowed` devuelve `false`, y `check` devuelve una decisión con `allowed` en false y el motivo, tal como se muestra en la llamada a `delete` anterior. Con la configuración predeterminada, cuando una llamada no puede devolver una decisión, devuelve `Err(speedle::Error)`. Los ejemplos propagan el error a `main` con `?`, imprimen `Speedle error: <mensaje>` en la salida de error estándar y finalizan con el código de salida 1.
