import { test } from '@japa/runner'
import { capturarErro } from '#tests/helpers/erros'
import { ErroDeValidacao, NaoAutenticado, RegraDeNegocioViolada } from '#shared/entities/erros'
import { Dinheiro } from '#shared/entities/objetos-de-valor/dinheiro'
import { Cliente } from '#modulos/clientes/entities/cliente'
import { Documento } from '#modulos/clientes/entities/objetos-de-valor/documento'
import { Email } from '#modulos/autenticacao/entities/objetos-de-valor/email'
import { servicoJwt } from '#shared/frameworks-drivers/jwt/servico-jwt'
import { Veiculo } from '#modulos/veiculos/entities/veiculo'
import { Placa } from '#modulos/veiculos/entities/objetos-de-valor/placa'
import { ItemOrdemServico } from '#modulos/ordens-servico/entities/item-ordem-servico'
import { OrdemServico } from '#modulos/ordens-servico/entities/ordem-servico'
import {
  StatusOrdemServico,
  StatusOS,
} from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'

test.group('Branches de domínio — igualdade (Entidade / ObjetoDeValor)', () => {
  test('Entidade.iguala compara por identidade', ({ assert }) => {
    const a = Cliente.criar({ nome: 'A', documento: Documento.criar('11144477735') })
    const b = Cliente.reconstituir({
      id: a.id,
      nome: 'X',
      documento: Documento.criar('11144477735'),
    })
    const c = Cliente.criar({ nome: 'C', documento: Documento.criar('11144477735') })
    assert.isTrue(a.iguala(b))
    assert.isFalse(a.iguala(c))
    assert.isFalse(a.iguala(undefined))
  })

  test('ObjetoDeValor.iguala compara por estrutura e tipo', ({ assert }) => {
    const d1 = Documento.criar('11144477735')
    const d2 = Documento.criar('11144477735')
    assert.isTrue(d1.iguala(d2))
    assert.isFalse(d1.iguala(undefined))
    assert.isFalse(d1.iguala(Dinheiro.deReais(1) as any))
  })
})

test.group('Branches de domínio — Objetos de Valor', () => {
  test('Dinheiro.multiplicar rejeita fator inválido', async ({ assert }) => {
    assert.instanceOf(
      await capturarErro(async () => Dinheiro.deReais(10).multiplicar(-1)),
      ErroDeValidacao
    )
    assert.instanceOf(
      await capturarErro(async () => Dinheiro.deReais(10).multiplicar(1.5)),
      ErroDeValidacao
    )
  })

  test('Email rejeita formato inválido e normaliza válido', async ({ assert }) => {
    assert.instanceOf(await capturarErro(async () => Email.criar('invalido')), ErroDeValidacao)
    assert.equal(Email.criar('  Joao@Oficina.COM ').valor, 'joao@oficina.com')
  })

  test('StatusOrdemServico.criar rejeita valor inválido', async ({ assert }) => {
    assert.instanceOf(
      await capturarErro(async () => StatusOrdemServico.criar('X' as StatusOS)),
      ErroDeValidacao
    )
  })
})

test.group('Branches de domínio — Entidades', () => {
  test('Veiculo rejeita ano e vínculo inválidos', async ({ assert }) => {
    assert.instanceOf(
      await capturarErro(async () =>
        Veiculo.criar({
          clienteId: 'c1',
          placa: Placa.criar('ABC1D23'),
          marca: 'M',
          modelo: 'X',
          ano: 1800,
        })
      ),
      ErroDeValidacao
    )
    const veiculo = Veiculo.criar({
      clienteId: 'c1',
      placa: Placa.criar('ABC1D23'),
      marca: 'M',
      modelo: 'X',
      ano: 2020,
    })
    assert.instanceOf(
      await capturarErro(async () => veiculo.vincularCliente('  ')),
      ErroDeValidacao
    )
  })

  test('ItemOrdemServico exige quantidade positiva', async ({ assert }) => {
    assert.instanceOf(
      await capturarErro(async () =>
        ItemOrdemServico.criar({
          tipo: 'PECA',
          referenciaId: 'p1',
          descricao: 'x',
          precoUnitario: Dinheiro.deReais(1),
          quantidade: 0,
        })
      ),
      ErroDeValidacao
    )
  })
})

test.group('Branches de domínio — ciclo de vida da OS', () => {
  function novaOS() {
    return OrdemServico.criar({ clienteId: 'c1', veiculoId: 'v1' })
  }

  test('passos fora do status esperado violam regra', async ({ assert }) => {
    for (const passo of [
      (os: OrdemServico) => os.recusar(),
      (os: OrdemServico) => os.renegociar(),
      (os: OrdemServico) => os.aguardarPagamento(),
      (os: OrdemServico) => os.aguardarAprovacao(),
      (os: OrdemServico) => os.iniciarExecucao(),
      (os: OrdemServico) => os.finalizar(),
      (os: OrdemServico) => os.entregar(),
      (os: OrdemServico) => os.registrarDiagnostico([]),
    ]) {
      assert.instanceOf(await capturarErro(async () => passo(novaOS())), RegraDeNegocioViolada)
    }
  })

  test('diagnóstico sem itens e orçamento sem diagnóstico violam regra', async ({ assert }) => {
    const os = novaOS()
    os.iniciarDiagnostico()
    assert.instanceOf(
      await capturarErro(async () => os.registrarDiagnostico([])),
      RegraDeNegocioViolada
    )
    assert.instanceOf(await capturarErro(async () => os.aguardarAprovacao()), RegraDeNegocioViolada)
  })

  test('descrição do problema acima de 1000 caracteres é rejeitada', async ({ assert }) => {
    const erro = await capturarErro(async () =>
      OrdemServico.criar({
        clienteId: 'c1',
        veiculoId: 'v1',
        descricaoDoProblema: 'x'.repeat(1001),
      })
    )
    assert.instanceOf(erro, ErroDeValidacao)
  })
})

test.group('Branches extras', () => {
  test('Email.toString devolve o valor normalizado', ({ assert }) => {
    assert.equal(String(Email.criar('A@B.COM')), 'a@b.com')
  })

  test('ServicoJwt.verificar rejeita token inválido', async ({ assert }) => {
    assert.instanceOf(
      await capturarErro(async () => servicoJwt.verificar('token-invalido')),
      NaoAutenticado
    )
  })
})
