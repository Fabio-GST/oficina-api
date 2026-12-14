import jwt from 'jsonwebtoken'
import { test } from '@japa/runner'
import env from '#start/env'
import { logarComoAdmin } from '#tests/helpers/banco'
import { abrirOrdem, passos, prepararSaga, responder } from '#tests/helpers/saga'

/** Token no formato emitido pela Function de autenticação por CPF (repo oficina-auth-lambda). */
function tokenDeCliente(clienteId: string) {
  return jwt.sign({ sub: clienteId, cpf: '11144477735', papel: 'cliente' }, env.get('JWT_SECRET'), {
    algorithm: 'HS256',
    expiresIn: '1h',
  })
}

test.group('HTTP Portal do cliente (JWT por CPF)', (group) => {
  prepararSaga(group, { comAdmin: true })

  test('cliente lista seus veículos e suas OS, mas não as de outro cliente', async ({
    client,
    assert,
  }) => {
    const a = await abrirOrdem()
    const b = await abrirOrdem()
    const token = tokenDeCliente(a.clienteId)

    const veiculos = await client.get('/me/vehicles').header('Authorization', `Bearer ${token}`)
    veiculos.assertStatus(200)
    assert.lengthOf(veiculos.body(), 1)

    const ordens = await client.get('/me/work-orders').header('Authorization', `Bearer ${token}`)
    ordens.assertStatus(200)
    assert.deepEqual(
      ordens.body().map((o: { id: string }) => o.id),
      [a.ordemId]
    )

    // OS do cliente B vista pelo cliente A → 404 (não revela existência)
    const alheia = await client
      .get(`/me/work-orders/${b.ordemId}`)
      .header('Authorization', `Bearer ${token}`)
    alheia.assertStatus(404)
    assert.equal(alheia.body().erro.codigo, 'RECURSO_NAO_ENCONTRADO')
  })

  test('detalhe mostra o orçamento a decidir e, depois, o link de pagamento', async ({
    client,
    assert,
  }) => {
    const ordem = await abrirOrdem()
    const token = tokenDeCliente(ordem.clienteId)
    const detalhar = () =>
      client.get(`/me/work-orders/${ordem.ordemId}`).header('Authorization', `Bearer ${token}`)

    const recebida = await detalhar()
    recebida.assertStatus(200)
    assert.isNull(recebida.body().orcamentoId)
    assert.notProperty(recebida.body(), 'saga')

    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    const aguardando = await detalhar()
    assert.equal(aguardando.body().status, 'AGUARDANDO_APROVACAO')
    assert.equal(aguardando.body().orcamentoId, orcamentoId)
    assert.isNull(aguardando.body().linkDePagamento)

    await passos.aprovar(ordem, orcamentoId)
    const pagando = await detalhar()
    assert.equal(pagando.body().status, 'AGUARDANDO_PAGAMENTO')
    assert.match(pagando.body().linkDePagamento, /^https:\/\/www\.mercadopago\.com\.br\//)
  })

  test('OS recusada mostra o motivo do encerramento', async ({ client, assert }) => {
    const ordem = await abrirOrdem()
    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    await responder('OrcamentoRecusado', ordem, { orcamentoId, motivo: 'Vou pensar' })
    await responder('DiagnosticoCancelado', ordem)

    const detalhe = await client
      .get(`/me/work-orders/${ordem.ordemId}`)
      .header('Authorization', `Bearer ${tokenDeCliente(ordem.clienteId)}`)
    assert.equal(detalhe.body().status, 'RECUSADA')
    assert.equal(detalhe.body().motivoDoEncerramento, 'Vou pensar')
  })

  test('a decisão sobre o orçamento não é mais feita aqui (Billing)', async ({ client }) => {
    const ordem = await abrirOrdem()
    const token = tokenDeCliente(ordem.clienteId)
    for (const acao of ['approval', 'refusal']) {
      const resposta = await client
        .post(`/me/work-orders/${ordem.ordemId}/${acao}`)
        .header('Authorization', `Bearer ${token}`)
      resposta.assertStatus(404)
    }
  })

  test('token de admin não acessa o portal do cliente (403) e sem token é 401', async ({
    client,
  }) => {
    const { autenticar } = await logarComoAdmin(client)
    ;(await autenticar(client.get('/me/work-orders'))).assertStatus(403)
    ;(await client.get('/me/work-orders')).assertStatus(401)
  })
})
