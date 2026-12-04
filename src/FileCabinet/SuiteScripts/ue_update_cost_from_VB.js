/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Invoice User Event: finds the vendor bill(s) related to this invoice and
 * copies the vendor's rate into a custom column field on each invoice line.
 *
 * Relationship used:
 *   Invoice.custbody_linked_transaction      -> Sales Order
 *   Vendor Bill.custbody_linked_transaction  -> same Sales Order
 *
 * Only invoice lines that are Inventory Items with class "Local" are updated.
 * Lines are matched on item; if an item appears on several bills, the rate
 * from the most recent bill is used.
 *
 * Runs in beforeSubmit so the values are saved with the invoice itself
 * (no second save, no recursion).
 */
define(['N/search', 'N/log'], (search, log) => {

    // ---- Configuration -----------------------------------------------------
    const UNIT_COST_FIELD = 'custcol2';            // your custom column field ID
    const TOTAL_COST_FIELD = 'custcol3';          // your total cost column field ID
    const LINKED_TXN_FIELD = 'custbody_linked_transaction'; // body field on invoice and vendor bill
    const ITEM_SUBLIST = 'item';
    const LOCAL_CLASS_ID = '1';                             // internal ID of the "Local" class (Setup > Accounting > Classes)
    const INVENTORY_ITEM_TYPE = 'InvtPart';                 // NetSuite item type code for Inventory Item
    // ------------------------------------------------------------------------

    const beforeSubmit = (context) => {
        const { type, newRecord, UserEventType } = context;
        if (type !== UserEventType.CREATE && type !== UserEventType.EDIT) return;

        try {
            const headerClass = String(newRecord.getValue({ fieldId: 'class' }) || '');
            const lineCount = newRecord.getLineCount({ sublistId: ITEM_SUBLIST });

            // Lines that qualify: Inventory Item + class "Local"
            const targetLines = [];
            for (let i = 0; i < lineCount; i++) {
                const itemType = newRecord.getSublistValue({ sublistId: ITEM_SUBLIST, fieldId: 'itemtype', line: i });
                if (itemType !== INVENTORY_ITEM_TYPE) continue;
                if (getLineClass(newRecord, i, headerClass) !== LOCAL_CLASS_ID) continue;
                targetLines.push(i);
            }
            if (!targetLines.length) {
                log.debug('Skipped', 'No Local inventory item lines');
                return;
            }

            // Sales Order from the linked transaction field
            const soId = newRecord.getValue({ fieldId: LINKED_TXN_FIELD });
            if (!soId) {
                log.debug('No linked transaction', `Invoice ${newRecord.id || '(new)'} has no ${LINKED_TXN_FIELD}`);
                return;
            }

            // Vendor rates from bills linked to the same Sales Order
            const rateByItem = getVendorBillRates(soId);
            if (!Object.keys(rateByItem).length) {
                log.debug('No related vendor bill lines', `Sales Order ${soId}`);
                return;
            }

            targetLines.forEach((i) => {
                const itemId = newRecord.getSublistValue({ sublistId: ITEM_SUBLIST, fieldId: 'item', line: i });
                const rate = rateByItem[itemId];
                if (rate === undefined) return;

                const qty = parseFloat(newRecord.getSublistValue({ sublistId: ITEM_SUBLIST, fieldId: 'quantity', line: i })) || 0;
                const totalCost = Math.round(rate * qty * 100) / 100;

                newRecord.setSublistValue({
                    sublistId: ITEM_SUBLIST,
                    fieldId: UNIT_COST_FIELD,
                    line: i,
                    value: rate
                });
                newRecord.setSublistValue({
                    sublistId: ITEM_SUBLIST,
                    fieldId: TOTAL_COST_FIELD,
                    line: i,
                    value: totalCost
                });
            });
        } catch (e) {
            // Don't block the invoice save if the lookup fails
            log.error('Unit cost update failed', e);
        }
    };

    /** Vendor rate per inventory item from bills linked to the Sales Order (most recent bill wins). */
    const getVendorBillRates = (soId) => {
        const rates = {};
        const results = search.create({
            type: search.Type.VENDOR_BILL,
            filters: [
                [LINKED_TXN_FIELD, 'anyof', soId], 'AND',
                ['mainline', 'is', 'F'], 'AND',
                ['taxline', 'is', 'F'], 'AND',
                ['shipping', 'is', 'F'], 'AND',
                ['cogs', 'is', 'F'], 'AND',
                ['item.type', 'anyof', INVENTORY_ITEM_TYPE]
            ],
            columns: [
                search.createColumn({ name: 'trandate', sort: search.Sort.DESC }),
                search.createColumn({ name: 'internalid', sort: search.Sort.DESC }),
                'item',
                'rate'
            ]
        });

        const paged = results.runPaged({ pageSize: 1000 });
        paged.pageRanges.forEach((range) => {
            paged.fetch({ index: range.index }).data.forEach((r) => {
                const item = r.getValue('item');
                if (!item || rates[item] !== undefined) return; // keep the first (most recent)
                const rate = parseFloat(r.getValue('rate'));
                if (!isNaN(rate)) rates[item] = rate;
            });
        });
        return rates;
    };

    /** Line class, falling back to the header class when the line has none. */
    const getLineClass = (rec, line, headerClass) =>
        String(rec.getSublistValue({ sublistId: ITEM_SUBLIST, fieldId: 'class', line }) || headerClass || '');

    return { beforeSubmit };
});