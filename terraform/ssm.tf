# Contrato com o pipeline de deploy: o CD lê estes parâmetros para montar o
# ConfigMap do serviço, sem depender do state do Terraform. O banco (MySQL) é
# do repositório oficina-infra-db, que publica o segredo `oficina/<amb>/db`.
locals {
  parametros = {
    "/oficina/${var.ambiente}/os/fila-url" = aws_sqs_queue.entrada.url
    "/oficina/${var.ambiente}/os/dlq-url"  = aws_sqs_queue.dlq.url
  }
}

resource "aws_ssm_parameter" "os" {
  for_each = local.parametros

  name  = each.key
  type  = "String"
  value = each.value
}
