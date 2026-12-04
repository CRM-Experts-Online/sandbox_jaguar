/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Vendor Bill - Copy Customer and Shipping Address from linked Sales Order
 *
 * Reads the Sales Order stored in custbody_linked_transaction on the
 * Vendor Bill, looks up that order's customer and shipping address, and
 * writes them into custom body fields on the bill. Runs only on CREATE and EDIT.
 *
 * custbody_linked_order_state is a custom list field. The state
 * abbreviation from the Sales Order is resolved to its full name via the
 * State record, then matched against the custom list entries (by full name
 * or abbreviation) and the field is set by the entry's internal ID.
 *
 * Governance: lookupFields (1) + State search (10) + custom list search (10) per save.
 *
 * Deployment:
 *   Applies To : Vendor Bill
 *   Event Type : (leave blank) - script filters CREATE / EDIT itself
 */
define(['N/search', 'N/log'], (search, log) => {

    // Custom field on the Vendor Bill that holds the Sales Order (List/Record: Transaction)
    const SO_FIELD = 'custbody_linked_transaction';

    // Custom list field for the state, and the custom list it uses
    const STATE_FIELD = 'custbody_linked_order_state';
    const STATE_LIST_ID = 'customlist_listof_states';   // <-- change to your custom list ID

    // Sales Order search column -> Vendor Bill field
    // useValue: true  = set the internal ID (for List/Record fields)
    // useValue: false = set the display text (for Free-Form Text fields)
    const FIELD_MAP = [
        { column: 'tranid',       target: 'custbody_linked_order_number',  useValue: false },
        { column: 'entity',       target: 'custbody_linked_cutomer',       useValue: false },
        { column: 'shipaddress1', target: 'custbody_linked_order_address', useValue: false },
        { column: 'shipcity',     target: 'custbody_linked_order_city',    useValue: false },
        { column: 'shipzip',      target: 'custbody_linked_order_zip',     useValue: false },
       { column: 'custbody_ava_vatbusinessid',      target: 'custbody_customer_tax_reg_number',     useValue: false }
    ];

    /**
     * lookupFields returns plain values for text fields and
     * [{ value, text }] for select fields - pick the right part.
     */
    const extract = (val, useValue) => {
        if (Array.isArray(val)) {
            if (!val.length) return '';
            return useValue ? val[0].value : (val[0].text || val[0].value || '');
        }
        return val || '';
    };

    /**
     * Finds the State record for an abbreviation (e.g. "ON") within a country
     * (e.g. "CA"). Returns { id, fullName, shortName } or null.
     */
    const findState = (shortName, countryCode) => {
        const filters = [['shortname', 'is', shortName]];
        if (countryCode) {
            filters.push('AND', ['country', 'anyof', countryCode]);
        }

        let result = null;
        search.create({
            type: 'state',
            filters,
            columns: ['fullname', 'shortname']
        }).run().each((r) => {
            result = {
                id: r.id,
                fullName: r.getValue('fullname'),
                shortName: r.getValue('shortname')
            };
            return false; // first match only
        });
        return result;
    };

    /**
     * Finds the entry in the custom state list whose name matches the
     * full state name or the abbreviation (case-insensitive).
     * Returns { id, name } or null.
     */
    const findListEntry = (names) => {
        const nameFilters = [];
        names.filter(Boolean).forEach((n, i) => {
            if (i > 0) nameFilters.push('OR');
            nameFilters.push(['name', 'is', n]);
        });
        if (!nameFilters.length) return null;

        let result = null;
        search.create({
            type: STATE_LIST_ID,
            filters: [nameFilters, 'AND', ['isinactive', 'is', 'F']],
            columns: ['name']
        }).run().each((r) => {
            result = { id: r.id, name: r.getValue('name') };
            return false; // first match only
        });
        return result;
    };

    /**
     * Sets the state custom list field by internal ID.
     * Matches the list entry on full state name (e.g. "Ontario")
     * or abbreviation (e.g. "ON").
     */
    const setStateField = (rec, stateAbbr, countryCode) => {
        if (!stateAbbr) {
            rec.setValue({ fieldId: STATE_FIELD, value: '' });
            return '';
        }

        const state = findState(stateAbbr, countryCode);
        const entry = findListEntry([state && state.fullName, stateAbbr]);

        if (entry) {
            rec.setValue({ fieldId: STATE_FIELD, value: entry.id });
            return entry.name;
        }

        log.audit('State not matched',
            `No entry in ${STATE_LIST_ID} for "${stateAbbr}"` +
            (state ? ` / "${state.fullName}"` : '') + ` (${countryCode || 'no country'})`);
        return '';
    };

    const beforeSubmit = (context) => {
        // Only run on Create and Edit
        if (context.type !== context.UserEventType.CREATE &&
            context.type !== context.UserEventType.EDIT) {
            return;
        }

        try {
            const bill = context.newRecord;
            const soId = bill.getValue({ fieldId: SO_FIELD });

            // No Sales Order linked - nothing to do
            if (!soId) {
                log.debug('No linked Sales Order', `Vendor Bill ${bill.id || '(new)'} - skipped`);
                return;
            }

            // On edit, skip the lookup if the linked Sales Order didn't change
            // and the fields are already filled
            if (context.type === context.UserEventType.EDIT && context.oldRecord) {
                const oldSoId = context.oldRecord.getValue({ fieldId: SO_FIELD });
                const targets = FIELD_MAP.map(({ target }) => target).concat(STATE_FIELD);
                const alreadyFilled = targets.every((fieldId) => bill.getValue({ fieldId }));
                if (String(oldSoId) === String(soId) && alreadyFilled) {
                    return;
                }
            }

            const soData = search.lookupFields({
                type: search.Type.SALES_ORDER,
                id: soId,
                columns: FIELD_MAP.map(({ column }) => column).concat(['shipstate', 'shipcountry'])
            });

            const values = {};
            FIELD_MAP.forEach(({ column, target, useValue }) => {
                const val = extract(soData[column], useValue);
                values[target] = val;
                bill.setValue({ fieldId: target, value: val });
            });

            // State: List/Record field
            const stateAbbr = extract(soData.shipstate, false);
            const countryCode = extract(soData.shipcountry, true);
            values[STATE_FIELD] = setStateField(bill, stateAbbr, countryCode);

            log.debug({
                title: `Vendor Bill ${bill.id || '(new)'} <- SO ${soId}`,
                details: JSON.stringify(values)
            });
        } catch (e) {
            log.error({ title: 'beforeSubmit error', details: e });
        }
    };

    return { beforeSubmit };
});