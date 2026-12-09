// Frozen function for legacy M2 regression; no instrument/account records.
  function m2NetRaw(r, h, solo) { // solo = con la sola volatilita dell'ultimo anno (riga di confronto nel riquadro)
    if (!r) return undefined;
    const e = raStima(r);
    if (e.leva) return null;
    if (e.P === null) return { net: null, why: e.why };
    const x = m2In(r);
    const sig = x.etf ? x.sig : Math.max(0.15, x.sig);
    const mdd = x.etf ? mddOf(r, sig, x.bond) : null;
    const pen = raPen(x, sig, mdd);
    // convenienza del prezzo live (utente 8/12: il netto deve premiare i prezzi convenienti): da -3 a +3 punti, 1° anno
    // intero, 2° 40%, 3° 15% (un prezzo conveniente non e un rendimento che si ripete ogni anno). Chi scende sia
    // a 1 sia a 3 mesi non riceve il premio: costa poco perche sta calando
    const cp = x.bond ? null : convPrezzo(r), pr = perf[String(r.isin || r.id || '')];
    const trend = !!pr && raCrescita(String(r.isin || r.id || '')) !== null && typeof pr.m === 'number' && typeof pr.m3 === 'number' ? Math.max(pr.m, pr.m3) : 0;
    const sfuma = clamp(1 + trend / 5, 0, 1); // 1 se almeno un periodo non scende, 0 con entrambi sotto -5%
    const cpPt = cp === null ? 0 : (cp > 0.5 ? sfuma : 1) * (cp - 0.5) * 6;
    const tDiv = e.govt ? 0.125 : x.etf ? 0.26 : (/^(IT|GB|HK|SG|BM|KY|JE|GG|IM|VG)/.test(String(r.isin || '')) ? 0.26 : 0.371);
    const tGain = e.govt ? 0.125 : 0.26;
    // SCENARI REALISTICI (utente 8/12): a lungo orizzonte la volatilita prevale sulla crescita. Il netto e il caso mediano:
    // chi oscilla piu di un indice mondiale rende, composto negli anni, meta della differenza fra i quadrati in meno.
    // Dal 2° anno (volatilita che torna verso quella di lungo periodo); il 1° anno resta com'era
    const vAnno = (k9) => (solo ? sig : sigAnno(r, sig, k9)), attrito = (k9) => Math.max(0, vAnno(k9) * vAnno(k9) - RA.sm * RA.sm) / 2 * 100;
    const att0 = Math.max(0, sig * sig - RA.sm * RA.sm) / 2 * 100; // azioni (8/12 sera): l'attrito vale anche il 1° anno
    let V = 1, B = 1, left = h, k = 0, b = null, l1 = null;
    // Media PG: stessa crescita fondamentale, senza attrito da varianza duplicato.
    let pgGrossMean = 1, pgMeanTaxBasis = 1;
    while (left > 1e-9) {
      const dt = Math.min(1, left);
      const lordo = e.T(k + 1) + e.A * RA.phi[Math.min(k, 4)] + (k === 0 ? e.G1 || 0 : (e.G2 || 0) * Math.pow(0.8, k - 1)) + cpPt * [1, 0.4, 0.15, 0, 0][Math.min(k, 4)];
      // azioni che non rispettano i due requisiti: lo stesso limite del rialzo atteso, in ogni anno
      const prezzo = Math.max(-90, (e.porta && !e.porta.ok ? azLim(lordo) : lordo) - e.dpaid - (k === 0 ? (x.etf ? pen : Math.max(pen, att0)) : Math.max(pen, attrito(k))) - 0.2);
      const pgPriceMean = Math.max(-90, (e.porta && !e.porta.ok ? azLim(lordo) : lordo) - e.dpaid - pen - 0.2);
      const pgDividend = pgGrossMean * e.dpaid / 100 * dt * (1 - tDiv);
      pgGrossMean = pgGrossMean * Math.pow(1 + pgPriceMean / 100, dt) + pgDividend;
      pgMeanTaxBasis += pgDividend; // ipotesi fiscale deterministica, non traiettorie di dividendi simulate
      if (k === 0) l1 = lordo;
      if (b === null) b = lordo - pen - 0.2 - (e.G1 || 0); // taratura di prudenza: senza la spinta della crescita
      const d = V * e.dpaid / 100 * dt * (1 - tDiv);
      V = V * Math.pow(1 + prezzo / 100, dt) + d; B += d;
      left -= dt; k++;
    }
    // il limite delle azioni vale su tutto, convenienza compresa: la sua voce va in fondo, con il taglio vero del 1° anno
    const P = e.voci.filter((z) => !String(z[0]).startsWith('Limite:'));
    if (h > 1 && e.G2) P.push(['Crescita del prezzo dal 2° anno (andamento passato)', e.G2]);
    if (cp !== null) P.push(['Convenienza prezzo live ' + Math.round(cp * 100) + '% *' + (sfuma < 1 && cp > 0.5 ? ' (in calo)' : ''), cpPt]);
    if (e.porta && !e.porta.ok) P.push(['Limite (ogni anno): ' + e.porta.no.join(', '), azLim(l1) - l1]);
    P.push(['Volatilita ' + Math.round(sig * 100) + '%' + (mdd ? ', ribasso ' + Math.round(mdd.v) + '%' : '') + ' (correzione, max ' + virg(RA.pen[x.etf ? 'e' : 's'].cap) + ')', -pen], ['Bollo', -0.2]);
    if (!x.etf && att0 > pen) P.push(['1° anno: attrito volatilita ' + Math.round(sig * 100) + '%', -(att0 - pen)]);
    if (h > 1 && attrito(1) > pen) P.push(['Dal 2° anno: volatilita ' + Math.round(vAnno(1) * 100) + '%', -attrito(1)]);
    const pe9 = modelLiveQuote(r), spOk = !!pe9 && Number.isFinite(pe9.sp) && pe9.sp >= 0, costo = (spOk ? Math.min(pe9.sp * 100, 5) : 0.2) + 0.02;
    P.push(['Spread ' + (spOk ? '' : '(stimato) ') + 'e commissioni 1 + 1 € (una tantum)', -costo]);
    // PG ricalcola separatamente spread e commissioni sul suo capitale: nessun doppio costo.
    const pgGrossMedian = V, pgTaxBasis = B;
    const pgHasSpread = !!pe9 && pe9.sp !== null && pe9.sp !== undefined;
    const pgSpreadObserved = pgHasSpread && Number.isFinite(pe9.sp) && pe9.sp >= 0 && pe9.sp < 1;
    const pgSpread = pgHasSpread ? (pgSpreadObserved ? pe9.sp : null) : 0.002;
    V *= 1 - costo / 100;
    const gain = V - B;
    const net = r2((V - (gain > 0 ? gain * tGain : 0) - 1) * 100);
    return { net, b: r2(b), mom: 0, sig, div: r2(e.dpaid), P, band: r2(sigScen(r, sig, h) * Math.sqrt(h) * 100 * (1 - tGain)), tDiv, tGain, V, B, pgGrossMedian, pgTaxBasis, pgSpread, pgSpreadObserved, pgGrossMean, pgMeanTaxBasis };
  }
  function m2Up() {}
