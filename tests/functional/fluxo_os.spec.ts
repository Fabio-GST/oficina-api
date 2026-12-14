import { test } from '@japa/runner'
import { ADMIN } from '#tests/helpers/banco'
import { errosDeContrato } from '#tests/helpers/contrato'
import { gerarCpf } from '#tests/helpers/dados'
import {
  mensagensPublicadas,
  passos,
  prepararSaga,
  responder,
  sagaDa,
  type OrdemAberta,
} from '#tests/helpers/saga'

/**
 * Fluxo principal ponta a ponta pela API do OS Service: a oficina abre a OS e
 * a Saga a conduz pelas respostas do Execução e do Billing (entregues aqui como
 * o consumidor da fila as entregaria), até a entrega do veículo.
 */
test.group('Fluxo de Ordem de Serviço com a Saga', (group) => {
  prepararSaga(group, { comAdmin: true })

  test('abre a OS, acompanha a Saga até FINALIZADA e entrega o veículo', async ({
    client,
    assert,
  }) => {
    const login = await client.post('/auth/login').json(ADMIN)
    login.assertStatus(200)
    const auth = (req: any) => req.header('Authorization', `Bearer ${login.body().token}`)

    // Sem token → 401
    ;(await client.get('/work-orders')).assertStatus(401)

    const cliente = await auth(
      client
        .post('/customers')
        .json({ nome: 'Maria', documento: gerarCpf(), email: 'maria@cliente.test' })
    )
    cliente.assertStatus(201)
    const veiculo = await auth(
      client.post('/vehicles').json({
        clienteId: cliente.body().id,
        placa: 'FLX1A23',
        marca: 'Fiat',
        modelo: 'Uno',
        ano: 2020,
      })
    )
    veiculo.assertStatus(201)

    const criada = await auth(
      client.post('/work-orders').json({
        clienteId: cliente.body().id,
        veiculoId: veiculo.body().id,
        descricaoDoProblema: 'Barulho ao frear',
        prioridade: 'ALTA',
      })
    )
    criada.assertStatus(201)
    assert.equal(criada.body().status, 'RECEBIDA')
    assert.equal(criada.body().descricaoDoProblema, 'Barulho ao frear')

    const ordemId = criada.body().id as string
    const ordem: OrdemAberta = {
      ordemId,
      sagaId: (await sagaDa(ordemId))!.id,
      clienteId: cliente.body().id,
    }

    const { orcamentoId, pagamentoId } = await passos.ateAguardarPagamento(ordem)

    const aguardando = await auth(client.get(`/work-orders/${ordemId}`))
    aguardando.assertStatus(200)
    assert.equal(aguardando.body().status, 'AGUARDANDO_PAGAMENTO')
    assert.equal(aguardando.body().orcamento, 439.8)
    assert.equal(aguardando.body().saga.passo, 'PAGAMENTO')
    assert.equal(aguardando.body().saga.orcamentoId, orcamentoId)
    assert.deepEqual(aguardando.body().saga.compensacoesPendentes, [
      'CancelarDiagnostico',
      'CancelarOrcamento',
    ])

    await passos.pagar(ordem, pagamentoId)
    await passos.enfileirar(ordem)
    await responder('ExecucaoFinalizada', ordem, { finalizadaEm: new Date().toISOString() })

    const finalizada = await auth(client.get(`/work-orders/${ordemId}`))
    assert.equal(finalizada.body().status, 'FINALIZADA')
    assert.equal(finalizada.body().saga.estado, 'CONCLUIDA')

    const entrega = await auth(client.post(`/work-orders/${ordemId}/delivery`))
    entrega.assertStatus(200)
    assert.equal(entrega.body().status, 'ENTREGUE')

    // Acompanhamento público, sem token.
    const tracking = await client.get(`/work-orders/${ordemId}/tracking`)
    tracking.assertStatus(200)
    assert.equal(tracking.body().status, 'ENTREGUE')

    // Tudo o que o OS Service publicou segue o contrato compartilhado.
    const publicadas = (await mensagensPublicadas()).filter((m) => m.ordemServicoId === ordemId)
    for (const mensagem of publicadas) {
      assert.deepEqual(errosDeContrato(mensagem), [], `${mensagem.tipo} fora do contrato`)
    }
    assert.equal(publicadas.find((m) => m.tipo === 'IniciarDiagnostico')!.dados.prioridade, 'ALTA')
  })
})
