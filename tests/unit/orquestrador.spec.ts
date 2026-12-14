import { test } from '@japa/runner'
import { ConflitoDeConcorrencia } from '#shared/use-cases/conflito-de-concorrencia'
import { RegraDeNegocioViolada } from '#shared/entities/erros'
import type { CaixaDeSaida } from '#shared/use-cases/caixa-de-saida'
import { OrdemServico } from '#modulos/ordens-servico/entities/ordem-servico'
import { SagaDaOrdem } from '#modulos/ordens-servico/entities/saga/saga-da-ordem'
import { EmissorDaSaga } from '#modulos/ordens-servico/use-cases/saga/comandos'
import { VerificarPrazosDaSaga } from '#modulos/ordens-servico/use-cases/saga/orquestrador'
import { capturarErro } from '#tests/helpers/erros'

const caixa: CaixaDeSaida = { registrar: async () => {} }
const semCadastro = { obterCliente: async () => null, obterVeiculo: async () => null }

test.group('EmissorDaSaga', () => {
  test('cliente ou veículo apagado impede montar o comando', async ({ assert }) => {
    const emissor = new EmissorDaSaga(caixa, semCadastro, semCadastro)
    const ordem = OrdemServico.criar({ clienteId: 'c1', veiculoId: 'v1' })
    const { saga } = SagaDaOrdem.iniciar(ordem.id, new Date())
    for (const tipo of ['IniciarDiagnostico', 'GerarOrcamento']) {
      const erro = await capturarErro(() => emissor.enviar([{ tipo, dados: {} }], saga, ordem))
      assert.instanceOf(erro, RegraDeNegocioViolada)
    }
  })
})

test.group('VerificarPrazosDaSaga', () => {
  function verificador(falha: Error) {
    const { saga } = SagaDaOrdem.iniciar('os-1', new Date())
    const sagas = {
      vencidas: async () => [saga],
      salvar: async () => {},
      buscarPorId: async () => saga,
      buscarPorOrdem: async () => saga,
    }
    const unidadeDeTrabalho = {
      executar: async () => {
        throw falha
      },
    }
    return new VerificarPrazosDaSaga(sagas, {} as never, {} as never, unidadeDeTrabalho, {
      agora: () => new Date(),
    })
  }

  test('Saga alterada por um evento ao mesmo tempo fica para a próxima rodada', async ({
    assert,
  }) => {
    assert.equal(await verificador(new ConflitoDeConcorrencia()).executar(), 0)
  })

  test('outros erros são propagados', async ({ assert }) => {
    const erro = await capturarErro(() => verificador(new Error('banco fora')).executar())
    assert.match(String(erro), /banco fora/)
  })
})
