import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import { logarComoAdmin } from '#tests/helpers/banco'
import { abrirOrdem, passos, prepararSaga, publicada, responder, sagaDa } from '#tests/helpers/saga'

test.group('HTTP Ordens de Serviço', (group) => {
  prepararSaga(group, { comAdmin: true })

  test('abre a OS com descrição do problema e inicia a Saga', async ({ client, assert }) => {
    const { autenticar } = await logarComoAdmin(client)
    const base = await abrirOrdem()
    const ordem = (await autenticar(client.get(`/work-orders/${base.ordemId}`))).body()

    const resposta = await autenticar(
      client.post('/work-orders').json({ clienteId: ordem.clienteId, veiculoId: ordem.veiculoId })
    )
    resposta.assertStatus(201)
    assert.equal(resposta.body().descricaoDoProblema, '')
    assert.lengthOf(resposta.body().itens, 0)
    const saga = await sagaDa(resposta.body().id)
    assert.equal(saga!.passo, 'DIAGNOSTICO')
  })

  test('lista a fila: pagamento antes de recebida; terminais ficam fora', async ({
    client,
    assert,
  }) => {
    const { autenticar } = await logarComoAdmin(client)
    const recebida = await abrirOrdem()
    const recebidaDepois = await abrirOrdem()
    const pagando = await abrirOrdem()
    await passos.ateAguardarPagamento(pagando)
    const cancelada = await abrirOrdem()
    await responder('DiagnosticoFalhou', cancelada, { motivo: 'Sem peça no mercado' })

    const fila = await autenticar(client.get('/work-orders'))
    fila.assertStatus(200)
    const ids = fila.body().map((o: { id: string }) => o.id)
    // Mesmo status: as mais antigas primeiro (abertas no mesmo segundo, empatam).
    assert.equal(ids[0], pagando.ordemId)
    assert.sameMembers(ids.slice(1), [recebida.ordemId, recebidaDepois.ordemId])
  })

  test('renegociação responde 202 com a nova revisão', async ({ client, assert }) => {
    const { autenticar } = await logarComoAdmin(client)
    const ordem = await abrirOrdem()
    await passos.diagnosticar(ordem)
    await passos.orcar(ordem)

    const resposta = await autenticar(client.post(`/work-orders/${ordem.ordemId}/renegotiation`))
    resposta.assertStatus(202)
    assert.equal(resposta.body().status, 'EM_DIAGNOSTICO')
    assert.equal(resposta.body().saga.revisao, 2)

    const deNovo = await autenticar(client.post(`/work-orders/${ordem.ordemId}/renegotiation`))
    deNovo.assertStatus(422)
  })

  test('cancelamento inicia as compensações; depois da fila é recusado', async ({
    client,
    assert,
  }) => {
    const { autenticar } = await logarComoAdmin(client)
    const ordem = await abrirOrdem()
    const { orcamentoId } = await passos.ateAguardarPagamento(ordem)

    const resposta = await autenticar(
      client.post(`/work-orders/${ordem.ordemId}/cancellation`).json({ motivo: 'Cliente desistiu' })
    )
    resposta.assertStatus(202)
    assert.equal(resposta.body().status, 'AGUARDANDO_PAGAMENTO')
    assert.equal(resposta.body().saga.estado, 'COMPENSANDO')
    assert.equal((await publicada('CancelarOrcamento')).dados.motivo, 'Cliente desistiu')

    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)
    const cancelada = await autenticar(client.get(`/work-orders/${ordem.ordemId}`))
    assert.equal(cancelada.body().status, 'CANCELADA')
    assert.equal(cancelada.body().saga.motivo, 'Cliente desistiu')

    const emExecucao = await abrirOrdem()
    const andamento = await passos.ateAguardarPagamento(emExecucao)
    await passos.pagar(emExecucao, andamento.pagamentoId)
    await passos.enfileirar(emExecucao)
    const recusado = await autenticar(
      client.post(`/work-orders/${emExecucao.ordemId}/cancellation`)
    )
    recusado.assertStatus(422)
  })

  test('entrega antes de finalizar é recusada', async ({ client }) => {
    const { autenticar } = await logarComoAdmin(client)
    const ordem = await abrirOrdem()
    const resposta = await autenticar(client.post(`/work-orders/${ordem.ordemId}/delivery`))
    resposta.assertStatus(422)
  })

  test('payload inválido retorna 422', async ({ client }) => {
    const { autenticar } = await logarComoAdmin(client)
    const r = await autenticar(client.post('/work-orders').json({ clienteId: 'nao-uuid' }))
    r.assertStatus(422)
    const longa = await autenticar(
      client.post('/work-orders').json({
        clienteId: randomUUID(),
        veiculoId: randomUUID(),
        descricaoDoProblema: 'x'.repeat(1001),
      })
    )
    longa.assertStatus(422)
  })

  test('OS inexistente retorna 404 em consulta, renegociação, cancelamento e entrega', async ({
    client,
  }) => {
    const { autenticar } = await logarComoAdmin(client)
    const id = randomUUID()
    ;(await autenticar(client.get(`/work-orders/${id}`))).assertStatus(404)
    ;(await autenticar(client.post(`/work-orders/${id}/renegotiation`))).assertStatus(404)
    ;(await autenticar(client.post(`/work-orders/${id}/cancellation`))).assertStatus(404)
    ;(await autenticar(client.post(`/work-orders/${id}/delivery`))).assertStatus(404)
    ;(await client.get(`/work-orders/${id}/tracking`)).assertStatus(404)
  })

  test('rotas da Fase 3 que saíram do OS Service não existem mais', async ({ client }) => {
    const { autenticar } = await logarComoAdmin(client)
    const ordem = await abrirOrdem()
    for (const rota of [
      `/work-orders/${ordem.ordemId}/approval`,
      `/work-orders/${ordem.ordemId}/budget-decision`,
      `/work-orders/${ordem.ordemId}/charge`,
    ]) {
      ;(await autenticar(client.post(rota))).assertStatus(404)
    }
    ;(await autenticar(client.get('/services'))).assertStatus(404)
    ;(await autenticar(client.get('/parts'))).assertStatus(404)
  })

  test('tempo médio de execução considera as OS finalizadas', async ({ client, assert }) => {
    const { autenticar } = await logarComoAdmin(client)
    const ordem = await abrirOrdem()
    const { pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await passos.pagar(ordem, pagamentoId)
    await passos.enfileirar(ordem)
    await responder('ExecucaoFinalizada', ordem, { finalizadaEm: new Date().toISOString() })

    const metrica = await autenticar(client.get('/metrics/average-execution-time'))
    metrica.assertStatus(200)
    assert.equal(metrica.body().ordensConsideradas, 1)
  })
})
