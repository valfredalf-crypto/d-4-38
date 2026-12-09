  function pgItalianTaxScenario({ etf = false, crypto = false } = {}) {
    if (crypto) return { applicable: false, status: 'separate_crypto_model', reason: 'Crypto: serve il modello con aliquota di scenario esplicita, non la fiscalita azioni/ETF' };
    // Nessuna fonte attuale espone quota white-list, periodo fiscale e documento
    // dell'emittente: nome, indice, domicilio e prefisso ISIN non la dimostrano.
    const tGain = 0.26, foreignWithholding = etf ? null : 0.15;
    const tDiv = etf ? 0.26 : 1 - (1 - foreignWithholding) * (1 - 0.26);
    return { applicable: true, status: 'scenario_not_verified', tGain, tDiv,
      whiteListSharePct: null, whiteListAsOf: null, whiteListSource: null, issuerTaxResidence: null,
      foreignDividendWithholding: foreignWithholding, italianDividendRate: 0.26,
      taxReliefOrRefundModelled: false, lawAssumedUnchanged: true,
      note: etf ? 'Scenario fiscale ETF 26% su guadagni e distribuzioni: quota white-list, data e fonte non verificate; nessun 12,5% dedotto dal nome. Ipotesi prudenziale rispetto alla sola agevolazione white-list, non attestazione del prelievo effettivo.' :
        'Scenario azioni: plusvalenze 26%; dividendi con ritenuta estera IPOTIZZATA 15%, poi Italia 26% sul netto frontiera (totale 37,1%). Residenza fiscale, trattato e ritenuta effettiva non verificati; nessuna inferenza dal prefisso ISIN. Crediti/rimborsi non modellati; il 37,1% non e un massimo garantito.' };
  }
