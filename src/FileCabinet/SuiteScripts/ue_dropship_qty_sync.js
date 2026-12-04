/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Drop Ship quantity & price sync (both directions)
 * -------------------------------------------------
 * Replaces the native "Update Drop Ship Order Quantities Automatically" preference.
 *
 *   PO edited → linked SO line updated
 *   SO edited → linked PO line updated
 *
 * A line is synced when its Quantity, Rate or Amount changes:
 *   - Quantity only changed → target Quantity set; target Amount scaled so the
 *     target's own unit price/cost is kept (Rate untouched).
 *   - Price (Rate/Amount) changed → target Rate and Amount set from the source
 *     line (only when price sync is on for that direction, see config).
 *     If the source Rate is blank, only the Amount is copied.
 *
 * Runs only for drop ship orders: the PO must be created from a Sales Order,
 * and each SO line must have Create PO = Drop Ship (see ALLOWED_CREATEPO).
 *
 * Deploy this ONE script twice:
 *   - Applies To: Purchase Order | Event: Edit (afterSubmit)
 *   - Applies To: Sales Order    | Event: Edit (afterSubmit)
 *
 * Loop safety: NetSuite does not run user event scripts on a record saved from
 * inside another user event script, so the two directions can't trigger each other.
 */
define(['N/record', 'N/search', 'N/log'], (record, search, log) => {

    // ---------------- Configuration ----------------
    // SO lines whose "Create PO" value is in this list are synced.
    //   'DropShip' = Drop Ship, 'SpecOrd' = Special Order
    const ALLOWED_CREATEPO = ['DropShip'];

    // Price sync per direction. NOTE: PO prices are your cost and SO prices are
    // your selling price, so copying one onto the other makes them equal.
    const SYNC_PRICE_PO_TO_SO = true;
    const SYNC_PRICE_SO_TO_PO = true;

    // Price level set on the SO line when a Rate is copied onto it.
    // '-1' = Custom (required for a manually entered rate).
    const SO_CUSTOM_PRICE_LEVEL = '-1';
    // ------------------------------------------------

    const ITEM = 'item';

    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const num = (v) => Number(v) || 0;
    const isBlank = (v) => v === '' || v === null || v === undefined;
    const get = (rec, fieldId, line) => rec.getSublistValue({ sublistId: ITEM, fieldId, line });
    const set = (rec, fieldId, line, value) => rec.setSublistValue({ sublistId: ITEM, fieldId, line, value });

    /** Map lineuniquekey → { qty, rate, amount } for the old record. */
    const oldLineMap = (oldRec) => {
        const map = {};
        const count = oldRec.getLineCount({ sublistId: ITEM });
        for (let i = 0; i < count; i++) {
            map[get(oldRec, 'lineuniquekey', i)] = {
                qty: num(get(oldRec, 'quantity', i)),
                rate: get(oldRec, 'rate', i),
                amount: num(get(oldRec, 'amount', i))
            };
        }
        return map;
    };

    /**
     * Compare a new line to its old version.
     * Returns null if nothing relevant changed, else the change details.
     */
    const diffLine = (newRec, i, old) => {
        const newQty = num(get(newRec, 'quantity', i));
        const newRate = get(newRec, 'rate', i);
        const newAmount = num(get(newRec, 'amount', i));

        const qtyChanged = newQty !== old.qty;
        const rateChanged = (isBlank(newRate) ? '' : num(newRate)) !== (isBlank(old.rate) ? '' : num(old.rate));
        // Amount counts as a price change only if it isn't explained by the qty change alone
        const unitOld = old.qty ? old.amount / old.qty : null;
        const unitNew = newQty ? newAmount / newQty : null;
        const unitChanged = unitOld !== null && unitNew !== null
            ? round2(unitOld * 10000) !== round2(unitNew * 10000)
            : newAmount !== old.amount;
        const priceChanged = rateChanged || unitChanged;

        if (!qtyChanged && !priceChanged) return null;
        return { oldQty: old.qty, newQty, newRate, newAmount, qtyChanged, priceChanged };
    };

    const proportional = (curAmt, curQty, fallbackQty, newQty) => {
        const base = curQty || fallbackQty;
        return base ? round2((curAmt / base) * newQty) : curAmt;
    };

    /**
     * nth line matching item. If `links` (array of PO ids per line) and `poId`
     * are given, only lines linked to that PO are counted (used on the SO).
     */
    const findLine = (rec, item, occurrence, poId, links) => {
        let hit = 0;
        const count = rec.getLineCount({ sublistId: ITEM });
        for (let i = 0; i < count; i++) {
            if (poId && links && String(links[i]) !== String(poId)) continue;
            if (String(get(rec, 'item', i)) !== String(item)) continue;
            hit++;
            if (hit === occurrence) return i;
        }
        return -1;
    };

    // Cache of item id → isdropshipitem, used only when 'createpo' is blank.
    const itemDropShipCache = {};
    const itemIsDropShip = (itemId) => {
        if (!(itemId in itemDropShipCache)) {
            try {
                const r = search.lookupFields({ type: search.Type.ITEM, id: itemId, columns: ['isdropshipitem'] });
                itemDropShipCache[itemId] = r.isdropshipitem === true || r.isdropshipitem === 'T';
            } catch (e) {
                itemDropShipCache[itemId] = false;
            }
        }
        return itemDropShipCache[itemId];
    };

    /**
     * True if the SO line is drop ship. Uses the line's 'createpo' value; if that
     * is blank, falls back to the item record's Drop Ship Item checkbox.
     */
    const isDropShipLine = (soRec, line) => {
        const createPo = get(soRec, 'createpo', line);
        if (!isBlank(createPo)) return ALLOWED_CREATEPO.indexOf(String(createPo)) !== -1;
        return ALLOWED_CREATEPO.indexOf('DropShip') !== -1 && itemIsDropShip(get(soRec, 'item', line));
    };

    /**
     * Linked PO id for every SO line (null if none).
     * Reads 'createdpo' first. For lines where it is blank, searches purchase
     * orders created from this SO and assigns them to drop ship lines by item,
     * in line order.
     */
    const getSoPoLinks = (soRec, soId) => {
        const count = soRec.getLineCount({ sublistId: ITEM });
        const links = [];
        let missing = false;
        for (let i = 0; i < count; i++) {
            const v = get(soRec, 'createdpo', i);
            links.push(isBlank(v) ? null : String(v));
            if (isBlank(v)) missing = true;
        }
        if (!missing) return links;

        // Fallback: PO lines created from this SO, grouped by item
        const poIdsByItem = {};
        search.create({
            type: search.Type.PURCHASE_ORDER,
            filters: [
                ['createdfrom', 'anyof', soId], 'AND',
                ['mainline', 'is', 'F'], 'AND',
                ['taxline', 'is', 'F'], 'AND',
                ['shipping', 'is', 'F']
            ],
            columns: [
                search.createColumn({ name: 'internalid', sort: search.Sort.ASC }),
                search.createColumn({ name: 'linesequencenumber', sort: search.Sort.ASC }),
                'item'
            ]
        }).run().each((r) => {
            const item = String(r.getValue('item'));
            if (!poIdsByItem[item]) poIdsByItem[item] = [];
            poIdsByItem[item].push(String(r.id));
            return true;
        });

        // Lines that already have createdpo use up their PO entry first
        for (let i = 0; i < count; i++) {
            if (!links[i]) continue;
            const queue = poIdsByItem[String(get(soRec, 'item', i))];
            const at = queue ? queue.indexOf(links[i]) : -1;
            if (at !== -1) queue.splice(at, 1);
        }

        for (let i = 0; i < count; i++) {
            if (links[i]) continue;
            if (!isDropShipLine(soRec, i)) continue;
            const queue = poIdsByItem[String(get(soRec, 'item', i))];
            if (queue && queue.length) links[i] = queue.shift();
        }
        log.debug('SO→PO links resolved by search', `SO ${soId}: ${JSON.stringify(links)}`);
        return links;
    };

    const isSalesOrder = (tranId) => {
        try {
            const res = search.lookupFields({ type: search.Type.TRANSACTION, id: tranId, columns: ['type'] });
            return (res.type && res.type[0] ? res.type[0].value : '') === 'SalesOrd';
        } catch (e) {
            return false;
        }
    };

    /**
     * Apply a source-line change to the target line.
     * targetIsSo: true when writing to the SO (sets Custom price level before Rate).
     */
    const applyChange = (target, line, c, syncPrice, targetIsSo) => {
        const curQty = num(get(target, 'quantity', line));
        const curAmt = num(get(target, 'amount', line));
        const curRate = get(target, 'rate', line);

        set(target, 'quantity', line, c.newQty);

        let newRate = null;
        let newAmount;
        if (c.priceChanged && syncPrice) {
            if (!isBlank(c.newRate)) {
                newRate = num(c.newRate);
                if (targetIsSo) set(target, 'price', line, SO_CUSTOM_PRICE_LEVEL);
                set(target, 'rate', line, newRate);
                newAmount = round2(newRate * c.newQty);
            } else {
                // Blank source rate: copy the amount. If the target line has a
                // rate, recalculate it so Rate × Qty still equals Amount.
                newAmount = c.newAmount;
                if (!isBlank(curRate) && c.newQty) {
                    newRate = Math.round((newAmount / c.newQty) * 10000) / 10000;
                    if (targetIsSo) set(target, 'price', line, SO_CUSTOM_PRICE_LEVEL);
                    set(target, 'rate', line, newRate);
                }
            }
        } else {
            newAmount = proportional(curAmt, curQty, c.oldQty, c.newQty);
        }
        set(target, 'amount', line, newAmount);

        return `qty ${curQty}→${c.newQty}, rate ${isBlank(curRate) ? '(blank)' : curRate}→` +
            `${newRate === null ? '(unchanged)' : newRate}, amount ${curAmt}→${newAmount}`;
    };

    const safeSave = (rec, label) => {
        try {
            rec.save({ enableSourcing: false, ignoreMandatoryFields: true });
        } catch (e) {
            // Typical cause: new qty below qty already fulfilled/received/billed.
            log.error(`${label} failed`, `${e.name} - ${e.message}`);
        }
    };

    // ======================= PO → SO =======================
    const syncPoToSo = (newRec, oldRec) => {
        const poId = newRec.id;
        const soId = newRec.getValue({ fieldId: 'createdfrom' });
        if (!soId || !isSalesOrder(soId)) return;

        const old = oldLineMap(oldRec);
        const changed = [];
        const seen = {};
        const count = newRec.getLineCount({ sublistId: ITEM });

        for (let i = 0; i < count; i++) {
            const item = get(newRec, 'item', i);
            seen[item] = (seen[item] || 0) + 1;
            const o = old[get(newRec, 'lineuniquekey', i)];
            if (!o) continue;
            const d = diffLine(newRec, i, o);
            if (d) changed.push(Object.assign({ item, occurrence: seen[item] }, d));
        }
        if (!changed.length) return;

        let soRec;
        try {
            soRec = record.load({ type: record.Type.SALES_ORDER, id: soId, isDynamic: false });
        } catch (e) {
            log.error('PO→SO: cannot load SO', `PO ${poId} → SO ${soId}: ${e.message}`);
            return;
        }

        const links = getSoPoLinks(soRec, soId);

        let updates = 0;
        changed.forEach((c) => {
            const line = findLine(soRec, c.item, c.occurrence, poId, links);
            if (line < 0) {
                log.audit('PO→SO: no linked SO line', `PO ${poId}, item ${c.item}, occurrence ${c.occurrence}`);
                return;
            }
            if (!isDropShipLine(soRec, line)) {
                log.debug('PO→SO: not drop ship, skipped', `SO ${soId} line ${line + 1} createpo=${get(soRec, 'createpo', line)}`);
                return;
            }
            if (!c.qtyChanged && !SYNC_PRICE_PO_TO_SO) return; // price-only change, price sync off
            const msg = applyChange(soRec, line, c, SYNC_PRICE_PO_TO_SO, true);
            log.audit('PO→SO', `SO ${soId} line ${line + 1}: ${msg}`);
            updates++;
        });

        if (updates) safeSave(soRec, `PO→SO (PO ${poId} → SO ${soId})`);
    };

    // ======================= SO → PO =======================
    const syncSoToPo = (newRec, oldRec) => {
        const soId = newRec.id;
        const old = oldLineMap(oldRec);

        // context.newRecord may not carry every line field (e.g. createdpo),
        // so read the saved SO instead.
        let soRec;
        try {
            soRec = record.load({ type: record.Type.SALES_ORDER, id: soId, isDynamic: false });
        } catch (e) {
            log.error('SO→PO: cannot load SO', `SO ${soId}: ${e.message}`);
            return;
        }
        const links = getSoPoLinks(soRec, soId);

        const byPo = {};
        const seen = {};
        const count = soRec.getLineCount({ sublistId: ITEM });

        for (let i = 0; i < count; i++) {
            const poId = links[i];
            if (!poId) continue;                      // no linked PO
            if (!isDropShipLine(soRec, i)) continue;  // linked PO, but not drop ship
            const item = get(soRec, 'item', i);
            const seenKey = `${poId}|${item}`;
            seen[seenKey] = (seen[seenKey] || 0) + 1;
            const o = old[get(soRec, 'lineuniquekey', i)];
            if (!o) continue;
            const d = diffLine(soRec, i, o);
            if (!d) continue;
            if (!d.qtyChanged && !SYNC_PRICE_SO_TO_PO) continue; // price-only change, price sync off
            (byPo[poId] = byPo[poId] || []).push(Object.assign({ item, occurrence: seen[seenKey] }, d));
        }

        Object.keys(byPo).forEach((poId) => {
            let poRec;
            try {
                poRec = record.load({ type: record.Type.PURCHASE_ORDER, id: poId, isDynamic: false });
            } catch (e) {
                log.error('SO→PO: cannot load PO', `SO ${soId} → PO ${poId}: ${e.message}`);
                return;
            }

            let updates = 0;
            byPo[poId].forEach((c) => {
                const line = findLine(poRec, c.item, c.occurrence, null);
                if (line < 0) {
                    log.audit('SO→PO: no matching PO line', `SO ${soId}, PO ${poId}, item ${c.item}, occurrence ${c.occurrence}`);
                    return;
                }
                const msg = applyChange(poRec, line, c, SYNC_PRICE_SO_TO_PO, false);
                log.audit('SO→PO', `PO ${poId} line ${line + 1}: ${msg}`);
                updates++;
            });

            if (updates) safeSave(poRec, `SO→PO (SO ${soId} → PO ${poId})`);
        });
    };

    // ======================= Entry point =======================
    const afterSubmit = (context) => {
        if (context.type !== context.UserEventType.EDIT) return;

        const recType = context.newRecord.type;
        if (recType === record.Type.PURCHASE_ORDER) {
            syncPoToSo(context.newRecord, context.oldRecord);
        } else if (recType === record.Type.SALES_ORDER) {
            syncSoToPo(context.newRecord, context.oldRecord);
        }
    };

    return { afterSubmit };
});