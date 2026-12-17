export interface PoloRede {
  idPolo: string;
  nome: string;
}

/**
 * Polos da rede Marcinei (MS) com IDs confirmados na API oficial da UniCesumar.
 */
export const POLOS_MARCINEI: PoloRede[] = [
  { idPolo: '596', nome: 'Nova Andradina - MS' },
  { idPolo: '673', nome: 'Ivinhema - MS' },
  { idPolo: '1270', nome: 'Rio Brilhante - MS' },
  { idPolo: '1196', nome: 'Maracaju - MS' },
  { idPolo: '1337', nome: 'Sidrolândia - MS' },
  { idPolo: '1376', nome: 'Nova Alvorada do Sul - MS' },
  { idPolo: '1947', nome: 'Itaporã - MS' },
  { idPolo: '1269', nome: 'Caarapó - MS' },
  { idPolo: '1644', nome: 'Fátima do Sul - MS' },
];

export const POLOS_MARCINEI_IDS = new Set(POLOS_MARCINEI.map((p) => p.idPolo));
