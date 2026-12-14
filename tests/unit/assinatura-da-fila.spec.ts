import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { EVENTOS_DA_SAGA } from '#modulos/ordens-servico/use-cases/saga/orquestrador'

/**
 * A assinatura da fila no tópico (terraform/variables.tf) filtra pelo atributo
 * `tipo`. Um evento que o orquestrador trata e que não está no filtro nunca
 * chegaria à fila, e a Saga ficaria parada até o prazo vencer.
 */
test.group('Assinatura da fila do OS Service', () => {
  test('o filtro do Terraform lista exatamente os eventos que o orquestrador trata', async ({
    assert,
  }) => {
    const variaveis = await readFile(
      new URL('../../terraform/variables.tf', import.meta.url),
      'utf8'
    )
    const bloco = variaveis.match(/variable "tipos_de_mensagem"[\s\S]*?default = \[([\s\S]*?)\]/)
    assert.isNotNull(bloco)
    const filtro = [...bloco![1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1])

    assert.sameMembers(filtro, [...EVENTOS_DA_SAGA])
    assert.lengthOf(filtro, EVENTOS_DA_SAGA.length)
  })
})
