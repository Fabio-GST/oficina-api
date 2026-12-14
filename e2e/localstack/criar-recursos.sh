#!/bin/bash
# Recria no LocalStack a mensageria e o armazém que o Terraform de cada
# repositório cria na AWS: o tópico de eventos, uma fila com DLQ por serviço
# assinando o tópico com o mesmo filtro por `tipo`, a tabela do Execução e uma
# fila "espiã" que recebe todas as mensagens, usada pelos cenários BDD.
#
# Os filtros são lidos dos `terraform/variables.tf` montados em /filtros, para
# o ambiente local nunca divergir do que vai para a AWS.
set -euo pipefail

REGIAO=us-east-1
CONTA=000000000000
TOPICO=$(awslocal sns create-topic --name oficina-eventos-local --query TopicArn --output text)

# Lista os tipos do bloco `variable "tipos_de_mensagem"` de um variables.tf.
tipos() {
  sed -n '/variable "tipos_de_mensagem"/,/^}/p' "$1" | grep -o '"[A-Za-z]*"' | grep -v '"tipos_de_mensagem"' | tr -d '"' | paste -sd, -
}

# JSON dos atributos montado em Python para não depender de escapes no shell.
json() { python3 -c "import json,sys; print(json.dumps($1))" "${@:2}"; }

criar_fila() {
  local nome=$1 filtro=$2
  local dlq_url dlq_arn url arn redrive atributos
  dlq_url=$(awslocal sqs create-queue --queue-name "$nome-dlq" --query QueueUrl --output text)
  dlq_arn=$(awslocal sqs get-queue-attributes --queue-url "$dlq_url" --attribute-names QueueArn --query Attributes.QueueArn --output text)
  redrive=$(json '{"VisibilityTimeout": "30", "RedrivePolicy": json.dumps({"deadLetterTargetArn": sys.argv[1], "maxReceiveCount": "5"})}' "$dlq_arn")
  url=$(awslocal sqs create-queue --queue-name "$nome" --attributes "$redrive" --query QueueUrl --output text)
  arn=$(awslocal sqs get-queue-attributes --queue-url "$url" --attribute-names QueueArn --query Attributes.QueueArn --output text)

  if [ -n "$filtro" ]; then
    atributos=$(json '{"RawMessageDelivery": "true", "FilterPolicyScope": "MessageAttributes", "FilterPolicy": json.dumps({"tipo": sys.argv[1].split(",")})}' "$filtro")
  else
    atributos='{"RawMessageDelivery": "true"}'
  fi
  awslocal sns subscribe --topic-arn "$TOPICO" --protocol sqs --notification-endpoint "$arn" \
    --attributes "$atributos" >/dev/null
  echo "fila $nome assinando: ${filtro:-todas as mensagens}"
}

criar_fila oficina-os-local "$(tipos /filtros/os.tf)"
criar_fila oficina-billing-local "$(tipos /filtros/billing.tf)"
criar_fila oficina-execucao-local "$(tipos /filtros/execucao.tf)"
criar_fila oficina-espia-local ""

awslocal dynamodb create-table --table-name oficina-execucao-local \
  --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
    AttributeName=gsi1pk,AttributeType=S AttributeName=gsi1sk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --global-secondary-indexes '[{"IndexName":"gsi1","KeySchema":[{"AttributeName":"gsi1pk","KeyType":"HASH"},{"AttributeName":"gsi1sk","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
  --billing-mode PAY_PER_REQUEST >/dev/null
echo "tabela oficina-execucao-local criada"

touch /tmp/recursos-prontos
echo "recursos da Saga prontos em $REGIAO/$CONTA"
