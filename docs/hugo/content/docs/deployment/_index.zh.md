+++
title = "部署"
description = "在 Go 应用中嵌入 Speedle，用已发布的容器镜像或 Homebrew 运行，或独立运行 PMS 和 ADS。"
weight = 304
draft = false
toc = true
linksection = true
tocheading = "h2"
categories = ["docs"]
bref = "嵌入模式、Docker 镜像、Homebrew、源码构建，以及独立的 PMS 和 ADS。"
lastmod = 2026-11-14T10:30:00+08:00
+++

Speedle 可以嵌入 Go 应用，也可以用一个已发布的容器镜像运行，或者作为独立的 PMS 和 ADS 服务运行。

- [嵌入模式](/docs/deployment/embedded/) 在 Go 进程内运行决策引擎。
- [Docker 镜像](/docs/deployment/docker/) 用 `docker.io/speedle/speedle` 或 `ghcr.io/teramoby/speedle` 运行 `speedle-pms`、`speedle-ads` 和 `spctl`。
- [Homebrew](/docs/deployment/homebrew/) 安装命令行工具和两个服务，并在本机做一次演示。

## 选择部署方式

通过[嵌入模式](/docs/deployment/embedded/)可以在 Go 进程内运行决策引擎。应用通过 REST 或 gRPC 调用 Speedle 时，可以使用[Docker 镜像](/docs/deployment/docker/)，也可以运行独立的 PMS 和 ADS。[Homebrew](/docs/deployment/homebrew/) 安装这些程序并在本机做一次演示。[快速入门](../../quick-start/)提供了完整的本地策略管理和授权验证步骤。

## 使用当前 Go 版本构建

在 Linux 或 macOS 上准备 Go 1.26.0（也可使用同一大版本的更新补丁版本）（推荐 Go 1.26.0）、Git 和命令行 shell。使用 Go modules，源码可放在任意可写目录，无需手工配置 `GOROOT`、`GOPATH`、`dep` 或 GOPATH 源码路径。

<!-- deployment-check: source-build -->
```bash
git clone --depth 1 https://github.com/teramoby/speedle-plus.git
cd speedle-plus
mkdir -p bin
go build -o ./bin/ ./cmd/spctl ./cmd/speedle-pms ./cmd/speedle-ads
```

生成的可执行文件为 `bin/spctl`、`bin/speedle-pms` 和 `bin/speedle-ads`。从源码根目录运行下面的本地示例，两个服务共享同一策略文件：

<!-- deployment-check: pms -->
```bash
./bin/speedle-pms --store-type file --filestore-loc ./docs-policies.json --endpoint 127.0.0.1:6733 --insecure=true
```

保持 PMS 运行，在同一源码目录的另一个终端启动 ADS：

<!-- deployment-check: ads -->
```bash
./bin/speedle-ads --store-type file --filestore-loc ./docs-policies.json --endpoint 127.0.0.1:6734 --insecure=true
```

使用新的策略文件；文件不存在时 PMS 会创建它。创建策略和验证 Allow/Deny 的完整请求见[快速入门](../../quick-start/)，结束后用 Ctrl+C 停止两个服务。默认关闭 gRPC，只有设置 `--grpc-endpoint` 才启用。此处明文 HTTP 仅用于本机示例，TLS 和客户端认证见[安全配置](../security/)。

## 发布二进制与容器映像

发布流程生成的每个发布版本都会附带适用于 macOS 和 Linux（amd64、arm64）的 `spctl`、`speedle-pms` 和 `speedle-ads` 预编译二进制，文件名格式为 `<命令>_<系统>_<架构>`，并附带 `checksums.txt`。请从 [Releases 页面](https://github.com/teramoby/speedle-plus/releases)下载，运行前先用 SHA-256 校验和核对每个文件；校验和文件与二进制位于同一发布版本中，只能用于发现下载不完整或文件损坏，不能验证发布内容是否遭到篡改。二进制和容器映像都由发布流程生成，因此从该流程加入后的第一个发布版本开始提供。

发布流程还会发布一个面向 Linux amd64 和 arm64 的多架构容器映像。其中包含 `speedle-pms`、`speedle-ads` 和 `spctl`，第一个参数决定启动哪个程序：

- Docker Hub：`docker.io/speedle/speedle`
- GHCR：`ghcr.io/teramoby/speedle`

匿名拉取可用。如果 GHCR 拒绝匿名拉取，请先执行 `docker login ghcr.io` 登录。

请拉取要部署的发布版本；`latest` 跟随最新发布版本：

<!-- deployment-template: image-pull -->
```bash
docker pull docker.io/speedle/speedle:latest
docker pull ghcr.io/teramoby/speedle:latest
```

需要按摘要固定时，可用 `docker buildx imagetools inspect docker.io/speedle/speedle:<标签>` 查看发布映像的摘要。

映像以 UID 65532 运行，并包含可写的 `/data` 目录用于文件存储。在映像名之后传入程序名和该程序的参数，每条命令各用一个终端运行：

<!-- deployment-template: image-run -->
```bash
docker run --rm -p 127.0.0.1:6733:6733 -v speedle-policies:/data docker.io/speedle/speedle:latest speedle-pms --store-type file --filestore-loc /data/policies.json --endpoint 0.0.0.0:6733 --insecure=true
docker run --rm -p 127.0.0.1:6734:6734 -v speedle-policies:/data docker.io/speedle/speedle:latest speedle-ads --store-type file --filestore-loc /data/policies.json --endpoint 0.0.0.0:6734 --insecure=true
```

PMS 没有内置的调用方身份认证；`127.0.0.1` 绑定把未认证的管理 API 限制在本机。请勿将这些端口发布到主机网络接口，也不要暴露给不受信任的网络。

映像包含公共 CA 证书包。1.7.0 和 1.7.1 发布时还没有该证书包；使用这些标签时，连接 TLS 端点需要提供 CA 文件。`--insecure=true` 仅用于本机示例，详见[安全配置](../security/)。[Docker 镜像](/docs/deployment/docker/)页面介绍 `spctl`、健康检查、Compose 和来源证明。

## Kubernetes 开发示例

使用当前 Kubernetes 集群和兼容的 `kubectl`。将以下内容保存为 `speedle-dev.yaml`。它使用 `apps/v1`，在同一 Pod 内让 PMS/ADS 共享文件，以非 root 用户运行应用，并通过内部 ClusterIP 服务访问。这是隔离开发环境示例：Pod 替换后，`emptyDir` 中的策略会丢失，HTTP 端点需要集群访问控制。清单中的映像使用 `<speedle-image>` 占位符；下面的应用步骤用 `SPEEDLE_IMAGE` 替换它，可设为发布标签，或使用摘要（digest）实现不可变固定；集群需要时配置 imagePullSecrets。

<!-- deployment-template: kubernetes -->
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: speedle-dev
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: speedle-dev
  template:
    metadata:
      labels:
        app: speedle-dev
    spec:
      initContainers:
        - name: policy-file
          image: busybox:1.37.0
          command: ["sh", "-c", "printf '{}\n' > /data/policies.json; chown 65532:65532 /data/policies.json; chmod 600 /data/policies.json"]
          volumeMounts:
            - name: policies
              mountPath: /data
      containers:
        - name: pms
          image: <speedle-image>
          args: ["speedle-pms", "--store-type", "file", "--filestore-loc", "/data/policies.json", "--endpoint", "0.0.0.0:6733", "--insecure=true"]
          ports:
            - containerPort: 6733
          readinessProbe:
            tcpSocket:
              port: 6733
          volumeMounts:
            - name: policies
              mountPath: /data
        - name: ads
          image: <speedle-image>
          args: ["speedle-ads", "--store-type", "file", "--filestore-loc", "/data/policies.json", "--endpoint", "0.0.0.0:6734", "--insecure=true"]
          ports:
            - containerPort: 6734
          readinessProbe:
            tcpSocket:
              port: 6734
          volumeMounts:
            - name: policies
              mountPath: /data
      volumes:
        - name: policies
          emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: speedle-dev
spec:
  type: ClusterIP
  selector:
    app: speedle-dev
  ports:
    - name: pms
      port: 6733
      targetPort: 6733
    - name: ads
      port: 6734
      targetPort: 6734
```

将 `SPEEDLE_IMAGE` 设置为实际部署的完整映像，例如 `docker.io/speedle/speedle:1.10.0`，或带 `@sha256:` 摘要的映像。下面的命令会保留已设置的值，未设置时默认使用 `1.10.0`；使用快速入门客户端时保持端口转发运行：

<!-- deployment-template: apply -->
```bash
SPEEDLE_IMAGE="${SPEEDLE_IMAGE:-docker.io/speedle/speedle:1.10.0}"
sed "s|<speedle-image>|$SPEEDLE_IMAGE|g" speedle-dev.yaml | kubectl apply -f -
kubectl rollout status deployment/speedle-dev
kubectl port-forward service/speedle-dev 6733:6733 6734:6734
```

## 生产部署

生产环境应使用持久化策略存储，将容器映像摘要（digest）固定到要部署的发布版本（发布重试可能重新推送版本标签），保护管理与决策端点，并为客户端和策略后端配置 TLS/mTLS。当前存储配置见[可插拔存储](../store/)，传输参数见[安全配置](../security/)。请按当前 etcd 文档部署和运维 etcd，不要继续使用已停止维护的 etcd-operator 示例。

仓库中保留了历史 Helm/Kubernetes 示例。旧的 Helm 2 `helm install -n ...`、`stable/etcd-operator`、`apps/v1beta2` 和 `r.authz.fun` 映像说明均不是本页的新部署流程。容器拉取、集群准入、仓库访问、存储与 rollout 依赖具体环境，应在目标集群中验证后再用于生产。
