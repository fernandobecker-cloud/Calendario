// Feriados nacionais do Brasil (Lei 662/1949 e alterações, Lei 14.759/2023 para o 20/11),
// mais Carnaval e Corpus Christi, que são ponto facultativo nacional mas param muita gente.
// Calculado aqui, sem API: as datas móveis saem da Páscoa.

const p2 = (n) => String(n).padStart(2, '0')
export const isoLocal = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`

// Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano).
export function pascoa(ano) {
  const a = ano % 19
  const b = Math.floor(ano / 100)
  const c = ano % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const mes = Math.floor((h + l - 7 * m + 114) / 31)
  const dia = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(ano, mes - 1, dia)
}

function somar(data, dias) {
  const d = new Date(data)
  d.setDate(d.getDate() + dias)
  return d
}

// [{ data: 'AAAA-MM-DD', nome, facultativo }]
export function feriadosDoAno(ano) {
  const p = pascoa(ano)
  const lista = [
    { data: `${ano}-01-01`, nome: 'Confraternização Universal' },
    { data: isoLocal(somar(p, -48)), nome: 'Carnaval', facultativo: true },
    { data: isoLocal(somar(p, -47)), nome: 'Carnaval', facultativo: true },
    { data: isoLocal(somar(p, -2)), nome: 'Sexta-feira Santa' },
    { data: `${ano}-04-21`, nome: 'Tiradentes' },
    { data: `${ano}-05-01`, nome: 'Dia do Trabalho' },
    { data: isoLocal(somar(p, 60)), nome: 'Corpus Christi', facultativo: true },
    { data: `${ano}-09-07`, nome: 'Independência do Brasil' },
    { data: `${ano}-10-12`, nome: 'Nossa Senhora Aparecida' },
    { data: `${ano}-11-02`, nome: 'Finados' },
    { data: `${ano}-11-15`, nome: 'Proclamação da República' },
    { data: `${ano}-12-25`, nome: 'Natal' },
  ]
  if (ano >= 2024) lista.push({ data: `${ano}-11-20`, nome: 'Dia da Consciência Negra' })
  return lista.sort((x, y) => x.data.localeCompare(y.data))
}

// { 'AAAA-MM-DD': { nome, facultativo } } dos anos pedidos.
export function mapaFeriados(anos) {
  const mapa = {}
  for (const ano of anos) {
    for (const f of feriadosDoAno(ano)) mapa[f.data] = f
  }
  return mapa
}
