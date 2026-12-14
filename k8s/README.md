# Kubernetes — OS Service (EKS)

Manifestos da API organizados com **Kustomize**: uma base comum e um overlay por
ambiente. O cluster, os namespaces, o Traefik, o tópico SNS e o API Gateway são
provisionados pelo repositório
[`oficina-infra-k8s`](https://github.com/Fabio-GST/oficina-infra-k8s); o banco
(RDS MySQL) e suas credenciais pelo
[`oficina-infra-db`](https://github.com/Fabio-GST/oficina-infra-db). A fila SQS
do serviço, a DLQ e a assinatura no tópico ficam em [`terraform/`](../terraform).

```
k8s/
  base/                 # ConfigMap, Deployment, Service, Ingress (/), HPA e Job de migração
  overlays/
    hml/                # branch homolog → namespace oficina-hml (1 réplica, LOG_LEVEL=debug)
    prod/               # branch main    → namespace oficina-prod (2 réplicas, LOG_LEVEL=info)
```

| Branch    | Overlay         | Namespace      | Tag da imagem           |
| --------- | --------------- | -------------- | ----------------------- |
| `homolog` | `overlays/hml`  | `oficina-hml`  | `hml` + SHA do commit   |
| `main`    | `overlays/prod` | `oficina-prod` | `prod` + SHA do commit  |

## O que cada recurso faz

| Arquivo (base)       | Recurso                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `configmap.yaml`     | Config não sensível (`oficina-config`): porta, log, driver de notificação, mensageria (`MENSAGERIA_DRIVER=aws`), prazos da Saga (`PRAZO_*_MINUTOS`), `NODE_OPTIONS` (agente New Relic) e `NEW_RELIC_APP_NAME` |
| `deployment.yaml`    | Deployment da API: probes `/health` (liveness) e `/health/ready` (readiness com banco), requests/limits. Cada pod também publica o outbox, consome a fila e verifica os prazos da Saga |
| `service.yaml`       | Service `ClusterIP`                                                                                            |
| `ingress.yaml`       | Ingress na raiz `/`, sem `ingressClassName` (o Traefik do namespace atende); `/billing` e `/execucao` vão aos outros serviços pelo prefixo mais longo |
| `hpa.yaml`           | HPA 2–5 réplicas por CPU (70%) e memória (80%)                                                                 |
| `migration-job.yaml` | Job `migration:run` + `db:seed` executado a cada deploy                                                        |

O **Secret `oficina-secrets` não é versionado**: o pipeline de CD o monta a cada
deploy a partir do AWS Secrets Manager (`oficina/<ambiente>/db`: `DB_HOST`,
`DB_PORT`, `DB_DATABASE`, `DB_USER`, `DB_PASSWORD`) e dos secrets do GitHub
(`APP_KEY`, `JWT_SECRET` e `NEW_RELIC_LICENSE_KEY`, opcional). Sem IRSA/External Secrets no
Learner Lab, essa é a forma de levar o segredo ao cluster sem gravá-lo no git.

O **ConfigMap `oficina-infra` também não é versionado**: o CD o cria com a URL
da fila (`/oficina/<ambiente>/os/fila-url`, gravada pelo `terraform/` deste
repositório) e o ARN do tópico (`/oficina/<ambiente>/eventos/topico-arn`, do
`oficina-infra-k8s`), lidos do SSM. Os pods falam com SNS e SQS pela role do nó.

## Renderizando e validando localmente

```bash
kubectl kustomize k8s/overlays/hml
```

```bash
kubectl kustomize k8s/overlays/prod | kubectl apply --dry-run=client -f -
```

## Aplicando manualmente (fora do CD)

Pré-requisito: sessão do Learner Lab ativa e credenciais no ambiente.

```bash
aws eks update-kubeconfig --region us-east-1 --name "$(aws ssm get-parameter --name /oficina/eks/nome --query Parameter.Value --output text)"
```

```bash
AMB=hml; NS=oficina-$AMB; \
SEGREDO=$(aws secretsmanager get-secret-value --secret-id oficina/$AMB/db --query SecretString --output text); \
kubectl -n $NS create secret generic oficina-secrets \
  --from-literal=DB_HOST="$(echo "$SEGREDO" | jq -r .DB_HOST)" \
  --from-literal=DB_PORT="$(echo "$SEGREDO" | jq -r .DB_PORT)" \
  --from-literal=DB_DATABASE="$(echo "$SEGREDO" | jq -r .DB_DATABASE)" \
  --from-literal=DB_USER="$(echo "$SEGREDO" | jq -r .DB_USER)" \
  --from-literal=DB_PASSWORD="$(echo "$SEGREDO" | jq -r .DB_PASSWORD)" \
  --from-literal=APP_KEY="$APP_KEY" --from-literal=JWT_SECRET="$JWT_SECRET" --from-literal=NEW_RELIC_LICENSE_KEY="$NEW_RELIC_LICENSE_KEY" \
  --dry-run=client -o yaml | kubectl apply -f -
```

```bash
AMB=hml; ler() { aws ssm get-parameter --name "$1" --query Parameter.Value --output text; }; \
kubectl -n oficina-$AMB create configmap oficina-infra \
  --from-literal=SQS_FILA_URL="$(ler /oficina/$AMB/os/fila-url)" \
  --from-literal=SQS_DLQ_URL="$(ler /oficina/$AMB/os/dlq-url)" \
  --from-literal=SNS_TOPICO_ARN="$(ler /oficina/$AMB/eventos/topico-arn)" \
  --dry-run=client -o yaml | kubectl apply -f -
```

```bash
kubectl -n oficina-hml delete job oficina-migracao --ignore-not-found; kubectl apply -k k8s/overlays/hml; kubectl -n oficina-hml wait --for=condition=complete job/oficina-migracao --timeout=300s; kubectl -n oficina-hml rollout status deployment/oficina-api --timeout=300s
```

## Acessando a API

O tráfego entra pelo API Gateway (parâmetro SSM `/oficina/<ambiente>/gateway/url`),
passa pelo NLB interno do Traefik e chega ao Ingress. Para um acesso direto de
diagnóstico:

```bash
kubectl -n oficina-hml port-forward svc/oficina-api 3333:80
```

## Demonstrando o autoescalonamento

```bash
kubectl -n oficina-hml get hpa -w
```

Em outro terminal, gere carga (ex.: [hey](https://github.com/rakyll/hey)) contra
a URL do gateway ou o port-forward: `hey -z 2m -c 50 http://localhost:3333/health`.
Com a CPU acima de 70%, o HPA sobe as réplicas até o máximo; ao cessar a carga,
retorna ao mínimo após a janela de estabilização.
