+++
title = "Python SDK"
description = "Añada el SDK de Speedle para Python y compruebe autorizaciones frente a un Speedle local."
weight = 20
aliases = ["/es/docs/api/sdk-python/"]
draft = false
toc = true
tocheading = "h2"
tags = ["api", "sdk"]
categories = ["docs"]
bref = "Instale speedle 1.10.0 con pip o uv, y luego llame a is_allowed y check frente a un Speedle local."
summary = "Instale speedle 1.10.0 con pip o uv, y luego llame a is_allowed y check frente a un Speedle local."
lastmod = 2026-11-07T19:43:15+08:00
+++

El SDK de Python requiere Python 3.10 o posterior, admite todas las versiones de Python publicadas en los últimos tres años; su única dependencia de tiempo de ejecución es `httpx`. Cuenta con un `Client` síncrono y un `AsyncClient` asíncrono con los mismos argumentos. Paquete: [`speedle`](https://pypi.org/project/speedle/) 1.10.0 en PyPI. Referencia: [speedle-sdk/python](https://github.com/teramoby/speedle-sdk/tree/main/python).

Los ejemplos comprueban la política descrita en la [descripción general de los SDK](/es/docs/sdks/#example-policy).

## Añadir la dependencia

Con pip, en un entorno virtual:

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install speedle==1.10.0
```

O con uv, en un proyecto uv:

```bash
uv add speedle==1.10.0
```

## Llamar a un Speedle local

Inicie Speedle y cree la política de ejemplo como se describe en la [descripción general de los SDK](/es/docs/sdks/#example-policy). Guarde este programa como `main.py`:

```python
import sys

from speedle import Auth, Client, SpeedleError

try:
    with Client(
        backend="speedle",
        endpoint="http://localhost:6734",
        auth=Auth.none(),
        service_name="docs",
    ) as speedle:
        allowed = speedle.is_allowed("alice", "get", "/docs/public")
        print(f"alice get /docs/public: allowed={allowed}")

        decision = speedle.check("alice", "delete", "/docs/public")
        print(f"alice delete /docs/public: allowed={decision.allowed} reason={decision.reason!r}")
except SpeedleError as e:
    print(f"Speedle error: {e}", file=sys.stderr)
    sys.exit(1)
```

Ejecútelo con `python main.py` en el entorno virtual, o con uv:

```bash
uv run main.py
```

Salida:

```text
alice get /docs/public: allowed=True
alice delete /docs/public: allowed=False reason=<Reason.NO_APPLICABLE_POLICIES: 3>
```


## Gestión de errores

Una solicitud denegada no constituye un error: `is_allowed` devuelve `False`, y `check` devuelve una decisión con `allowed` en false y el motivo, tal como se muestra en la llamada a `delete` anterior. Con la configuración predeterminada, cuando una llamada no puede devolver una decisión, el SDK genera una excepción `SpeedleError`. Los ejemplos la capturan, imprimen `Speedle error: <mensaje>` en la salida de error estándar y finalizan con el código de salida 1.
