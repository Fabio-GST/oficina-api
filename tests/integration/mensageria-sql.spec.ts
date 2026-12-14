import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { ConflitoDeConcorrencia } from '#shared/use-cases/conflito-de-concorrencia'
import { criarMensagem, type Mensagem } from '#shared/use-cases/mensagem'
import { PublicarPendentes } from '#shared/use-cases/publicar-pendentes'
import { PublicadorEmMemoria } from '#shared/frameworks-drivers/mensageria/publicador-em-memoria'
import { UnidadeDeTrabalhoLucid } from '#shared/frameworks-drivers/unidade-de-trabalho'
import {
  CaixaDeSaidaSql,
  RegistroDeMensagensProcessadasSql,
} from '#shared/frameworks-drivers/banco/caixa-de-saida-sql'
import {
  data,
  ehViolacaoDeUnicidade,
  lerData,
  lerDataOpcional,
  lerJson,
  linhasAfetadas,
} from '#shared/frameworks-drivers/banco/sql'
import { capturarErro } from '#tests/helpers/erros'
import { prepararSaga as prepararBanco } from '#tests/helpers/saga'

const AGORA = new Date('2026-12-14T12:00:00.000Z')
const contexto = () => ({ sagaId: randomUUID(), ordemServicoId: randomUUID() })
const mensagem = (tipo: string) => criarMensagem(tipo, contexto(), {}) as Mensagem

test.group('Caixa de saída e consumidor em SQL', (group) => {
  prepararBanco(group)

  test('mensagem registrada fica pendente com o contexto de rastreamento', async ({ assert }) => {
    const caixa = await app.container.make(CaixaDeSaidaSql)
    const m = mensagem('OrcamentoGerado')
    await caixa.registrar(m)
    const [pendente] = await caixa.pendentes(10)
    assert.deepEqual(pendente.mensagem, m)
    assert.deepEqual(pendente.rastreamento, {})
  })

  test('registro na unidade de trabalho só vale se ela confirmar', async ({ assert }) => {
    const caixa = await app.container.make(CaixaDeSaidaSql)
    const unidade = await app.container.make(UnidadeDeTrabalhoLucid)
    await capturarErro(() =>
      unidade.executar(async () => {
        await caixa.registrar(mensagem('A'))
        throw new Error('desfaz')
      })
    )
    assert.lengthOf(await caixa.pendentes(10), 0)

    // Unidades aninhadas compartilham a transação.
    await unidade.executar(() => unidade.executar(() => caixa.registrar(mensagem('B'))))
    assert.lengthOf(await caixa.pendentes(10), 1)
  })

  test('publica na ordem de registro, respeita o limite e confirma', async ({ assert }) => {
    const caixa = await app.container.make(CaixaDeSaidaSql)
    for (const tipo of ['A', 'B', 'C']) await caixa.registrar(mensagem(tipo))
    const publicador = new PublicadorEmMemoria()
    const publicar = new PublicarPendentes(caixa, publicador)

    assert.equal(await publicar.executar(2), 2)
    assert.equal(await publicar.executar(2), 1)
    assert.equal(await publicar.executar(2), 0)
    assert.deepEqual(
      publicador.publicadas.map((m) => m.tipo),
      ['A', 'B', 'C']
    )
    const linhas = await db.from('mensagens_de_saida').whereNull('publicada_em')
    assert.lengthOf(linhas, 0)
  })

  test('falha do broker mantém as pendentes para nova tentativa', async ({ assert }) => {
    const caixa = await app.container.make(CaixaDeSaidaSql)
    for (let i = 0; i < 3; i++) await caixa.registrar(mensagem('A'))
    let chamadas = 0
    const instavel = {
      publicar: async () => {
        if (++chamadas === 2) throw new Error('SNS indisponível')
      },
    }
    const erro = await capturarErro(() => new PublicarPendentes(caixa, instavel).executar())
    assert.equal((erro as Error).message, 'SNS indisponível')
    assert.lengthOf(await caixa.pendentes(10), 2)
  })

  test('remove publicadas e processadas além da retenção', async ({ assert }) => {
    const caixa = await app.container.make(CaixaDeSaidaSql)
    const registro = await app.container.make(RegistroDeMensagensProcessadasSql)
    await caixa.registrar(mensagem('Antiga'))
    await caixa.registrar(mensagem('Pendente'))
    const [antiga] = await caixa.pendentes(1)
    await antiga.confirmar()
    await registro.marcar(randomUUID())

    const futuro = new Date(Date.now() + 60_000)
    assert.equal(await caixa.removerPublicadasAntesDe(futuro), 1)
    assert.equal(await registro.removerAntesDe(futuro), 1)
    assert.lengthOf(await caixa.pendentes(10), 1, 'pendente nunca é removida')
  })

  test('marcar o mesmo id duas vezes é conflito', async ({ assert }) => {
    const registro = await app.container.make(RegistroDeMensagensProcessadasSql)
    const id = randomUUID()
    assert.isFalse(await registro.jaProcessada(id))
    await registro.marcar(id)
    assert.isTrue(await registro.jaProcessada(id))
    assert.instanceOf(await capturarErro(() => registro.marcar(id)), ConflitoDeConcorrencia)
  })

  test('erro que não é de chave única é propagado como está', async ({ assert }) => {
    assert.isFalse(ehViolacaoDeUnicidade(new Error('outro')))
    assert.isFalse(ehViolacaoDeUnicidade(null))
    assert.isNull(lerDataOpcional(undefined))
    const erro = await capturarErro(() =>
      app.container
        .make(CaixaDeSaidaSql)
        .then((caixa) => caixa.registrar({ id: randomUUID() } as never))
    )
    assert.notInstanceOf(erro, ConflitoDeConcorrencia)
  })
})

test.group('Conversões entre o domínio e o MySQL', () => {
  test('datas vão em UTC no formato DATETIME(3) e voltam iguais', ({ assert }) => {
    assert.equal(data(AGORA), '2026-12-14 12:00:00.000')
    assert.isNull(data(null))
    assert.deepEqual(lerData('2026-12-14 12:00:00.000'), AGORA)
    assert.deepEqual(lerData('2026-12-14T09:00:00.000-03:00'), AGORA)
    assert.strictEqual(lerData(AGORA), AGORA)
    assert.isNull(lerDataOpcional(null))
  })

  test('JSON chega como texto (SQLite) ou já interpretado (MySQL)', ({ assert }) => {
    assert.deepEqual(lerJson('{"a":1}'), { a: 1 })
    assert.deepEqual(lerJson({ a: 1 }), { a: 1 })
  })

  test('chave duplicada do MySQL vira conflito; linhas afetadas em qualquer driver', ({
    assert,
  }) => {
    assert.isTrue(ehViolacaoDeUnicidade({ code: 'ER_DUP_ENTRY' }))
    assert.isTrue(ehViolacaoDeUnicidade({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' }))
    assert.equal(linhasAfetadas([1, 2]), 2)
    assert.equal(linhasAfetadas(1), 1)
  })
})
