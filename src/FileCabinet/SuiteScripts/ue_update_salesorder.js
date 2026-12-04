/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Script parameters:
 *   custscript_update_so_class_national - internal ID of the "National" class
 *   custscript_update_so_class_local    - internal ID of the "Local" class
 *
 * Local class invoices: unit cost (custcol2) = weighted cost of the fulfilled lots
 * (customrecord_pmp_package.custrecord_blucost, matched on custrecord_bol), total cost (custcol3) = unit cost x qty.
 */
define(['N/record', 'N/search', 'N/ui/serverWidget', 'N/runtime', './errorLogger'],
    /**
     * @param {record} record
     * @param {search} search
     */
    (record, search, ui, runtime, errorLogger) => {

        // ---- Local-class lot (BOL) cost configuration --------------------------
        const UNIT_COST_FIELD = 'custcol2';                     // unit cost column
        const TOTAL_COST_FIELD = 'custcol3';                    // total cost column
        const LINKED_TXN_FIELD = 'custbody_linked_transaction'; // body field on invoice (fallback for the SO)
        const INVENTORY_ITEM_TYPE = 'InvtPart';                 // NetSuite item type code for Inventory Item
        const LOT_RECORD_TYPE = 'customrecord_pmp_package';     // custom record holding the BOL cost
        const LOT_BOL_FIELD = 'custrecord_bol';                 // BOL on that record = lot number on the fulfillment
        const LOT_COST_FIELD = 'custrecord_blucost';            // cost per unit on that record
        // ------------------------------------------------------------------------

        /**
         * Function definition to be triggered before record is loaded.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {string} scriptContext.type - Trigger type
         * @param {Form} scriptContext.form - Current form
         * @Since 2015.2
         */
        const beforeLoad = (scriptContext) => {

            try {

                const cForm = scriptContext.form;

                const field = cForm.addField({
                    id: 'custpage_vendor',
                    label: 'Vendor',
                    type: ui.FieldType.LONGTEXT
                    //source:'customsearch_vendor_list'
                });
                log.debug('field', field);


            } catch (er) {
                log.error('ERROR', er.toString());
            }

        };

        /**
         * Function definition to be triggered before record is submitted.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {Record} scriptContext.oldRecord - Old record
         * @param {string} scriptContext.type - Trigger type
         * @Since 2015.2
         */
        const beforeSubmit = (scriptContext) => {
            const scriptObj = runtime.getCurrentScript();

            const rec = scriptContext.newRecord;
            if (rec.type == 'invoice' || rec.type == 'creditmemo') {
                updateDeinedCost(scriptContext, scriptObj);
            }

            // Credit memo created from a Return Authorization: take unit / total cost from the RMA lines.
            // Runs after updateDeinedCost (so it wins) and before the profit / commission block (so that uses it).
            if (rec.type == 'creditmemo') {
                updateCostFromRMA(rec);
            }

            if (rec.type == 'salesorder') {
                const customeriD = rec.getValue('entity');
                log.debug('customeriD', customeriD);
                const eType = rec.getValue('custbody_entity_type');

                if (eType == 'Project') {
                    rec.setValue('custbody_project', customeriD);
                }

                if (customeriD) {
                    const getParent = search.lookupFields({
                        type: 'customer',
                        id: customeriD,
                        columns: ['parent']
                    });

                    log.debug('getParent', getParent);

                    if (getParent.parent.length > 0) {
                        const parentId = getParent.parent[0].value;
                        log.debug('parentId', parentId);

                        rec.setValue('custbody5', parentId);
                    }
                }

                const Scount = rec.getLineCount('salesteam');
                log.debug('Scount', Scount);

                for (let y = 0; y < Scount; y++) {

                    const slaesRep = rec.getSublistValue({
                        sublistId: 'salesteam',
                        fieldId: 'employee',
                        line: y
                    });


                    const isprimary = rec.getSublistValue({
                        sublistId: 'salesteam',
                        fieldId: 'isprimary',
                        line: y
                    });

                    if (isprimary == false || isprimary == 'F') {
                        log.debug('sales rep2', slaesRep);
                        rec.setValue('custbody_secondary_sales_rep', slaesRep);
                    }



                }



            }


            if (rec.type == 'invoice' || rec.type == 'creditmemo') {

                try {

                    const ccChecked = rec.getValue('custbody86');

                    const sclass = rec.getValue('class');

                    const commPercent = rec.getValue('custbody_commission_header') || 10;

                    const count = rec.getLineCount('item');

                    let totalEstProfit = 0;

                    let totalcost = 0;

                    let totalCommission = 0;

                    let totalCCfee = 0;

                    let totalrev = 0;

                    let cost = rec.getValue('total');

                    const custiD = rec.getValue('entity');

                    const getParent = search.lookupFields({
                        type: 'customer',
                        id: custiD,
                        columns: ['parent']
                    });

                    log.debug('getParent', getParent);

                    if (getParent.parent.length > 0) {
                        const parentId = getParent.parent[0].value;
                        log.debug('parentId', parentId);

                        rec.setValue('custbody5', parentId);
                    }




                    for (let x = 0; x < count; x++) {

                        let amountRev = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'amount',
                            line: x
                        });

                        const aRate = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'rate',
                            line: x
                        });
                        rec.setSublistValue({
                            sublistId: 'item',
                            fieldId: 'custcol_custom_rate',
                            value: aRate,
                            line: x
                        });

                        rec.setSublistValue({
                            sublistId: 'item',
                            fieldId: 'class',
                            value: sclass,
                            line: x
                        });

                        rec.setSublistValue({
                            sublistId: 'item',
                            fieldId: 'custcol_invoice_amount',
                            value: amountRev,
                            line: x
                        });

                        const itemType = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'itemtype',
                            line: x
                        });

                        const qty = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'quantity',
                            line: x
                        });

                        const costRate = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'costestimaterate',
                            line: x
                        });

                        let customCostRate = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'custcol2',
                            line: x
                        });

                        log.debug('customCostRate', customCostRate);

                        if (!customCostRate) {

                            customCostRate = costRate;
                            /* rec.setSublistValue({
                                 sublistId: 'item',
                                 fieldId: 'custcol2',
                                 value: costRate,
                                 line: x
                             })*/

                        }

                        if (customCostRate == 0.00000) {

                            customCostRate = costRate;
                            rec.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol2',
                                value: Number(costRate).toFixed(5),
                                line: x
                            });

                            rec.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol3',
                                value: Number(parseFloat(customCostRate) * qty).toFixed(5),
                                line: x
                            });

                        }




                        let grofit = (parseFloat(customCostRate) * qty);

                        grofit = amountRev - grofit;

                        rec.setSublistValue({
                            sublistId: 'item',
                            fieldId: 'custcol_gross_profit',
                            value: grofit.toFixed(2),
                            line: x
                        });

                        if (itemType == 'OthCharge') {
                            log.debug('othercharge');
                            continue;
                        }


                        amountRev = rec.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'amount',
                            line: x
                        });

                        totalrev = totalrev + amountRev;




                        if (commPercent) {

                            const amt = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'amount',
                                line: x
                            });
                            log.debug('amt', amt);

                            cost = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol3',
                                line: x
                            }) || 0;
                            log.debug('cost', cost);

                            const estProfit = parseFloat(amt) - parseFloat(cost);

                            totalcost = parseFloat(totalcost) + parseFloat(cost);

                            log.debug('estProfit', estProfit);


                            if (estProfit && commPercent) {




                                const total = parseFloat(estProfit) * parseFloat(commPercent);

                                totalEstProfit = parseFloat(totalEstProfit) + estProfit;

                                const totalAmt = total / 100;

                                log.debug('total', total);

                                log.debug('totalAmt', totalAmt);

                                rec.setSublistValue({
                                    sublistId: 'item',
                                    fieldId: 'custcol_commission_amount',
                                    value: totalAmt,
                                    line: x
                                });

                                totalCommission = parseFloat(totalCommission) + totalAmt;
                            }
                        }


                    }



                    rec.setValue('custbody_total_cost', totalcost);

                    rec.setValue('custbody_total_revenue', totalrev);

                    const dDiff = parseFloat(rec.getValue('custbody_total_revenue')) - parseFloat(totalcost);

                    log.debug('dDiff', dDiff);

                    rec.setValue('custbody_dollar_diffrence', dDiff);




                    if (ccChecked) {
                        const getfee = rec.getValue('custbody87');

                        const ccCalculated = parseFloat(rec.getValue('custbody_total_revenue')) * parseFloat(0.024);

                        rec.setValue('custbody87', 0.024);

                        rec.setValue('custbody_total_cc_fee', ccCalculated);

                        if (rec.type == 'creditmemo') {
                            rec.setValue('custbody_estimated_profit', parseFloat(totalEstProfit));

                            rec.setValue('custbody_dollar_diffrence', parseFloat(dDiff) - parseFloat(ccCalculated));
                        } else {
                            rec.setValue('custbody_estimated_profit', parseFloat(totalEstProfit) - parseFloat(ccCalculated));

                            rec.setValue('custbody_dollar_diffrence', parseFloat(dDiff) - parseFloat(ccCalculated));
                        }




                    } else {
                        rec.setValue('custbody_total_cc_fee', 0);

                        rec.setValue('custbody_estimated_profit', totalEstProfit);
                    }

                    let nCommission = rec.getValue('custbody_dollar_diffrence') * commPercent;

                    nCommission = nCommission / 100;

                    log.debug('nCommission', nCommission);

                    if (rec.type == 'creditmemo') {
                        rec.setValue('custbody_total_commission', (nCommission * -1));
                    } else {
                        rec.setValue('custbody_total_commission', nCommission);

                    }




                    const getProject = searchProject(rec.getValue('entity'));


                    const Scount = rec.getLineCount('salesteam');
                    log.debug('Scount', Scount);

                    let sComm;
                    if (getProject.length == 1) {
                        sComm = nCommission / 1;

                        if (rec.type == 'creditmemo') {
                            rec.setValue('custbody_sales_rep_commission', (sComm * -1));
                        } else {
                            rec.setValue('custbody_sales_rep_commission', sComm);
                        }


                    } else if (getProject.length == 2) {
                        sComm = nCommission / 2;

                        if (rec.type == 'creditmemo') {
                            rec.setValue('custbody_sales_rep_commission', (sComm * -1));
                        } else {
                            rec.setValue('custbody_sales_rep_commission', sComm);
                        }
                    } else {

                    }

                    // declared here (not inside the if) so it is still in scope for the logs below
                    let salesreplist;

                    if (getProject.length > 0) {

                        salesreplist = [];

                        let secondaryRep = '';

                        for (let y = 0; y < Scount; y++) {

                            const slaesRep = rec.getSublistValue({
                                sublistId: 'salesteam',
                                fieldId: 'employee',
                                line: y
                            });


                            const isprimary = rec.getSublistValue({
                                sublistId: 'salesteam',
                                fieldId: 'isprimary',
                                line: y
                            });
                            if (isprimary == true || isprimary == 'T') {

                                for (let x = 0; x < getProject.length; x++) {

                                    const sales1 = getProject[x];

                                    if (sales1 == slaesRep) {

                                        const objs = {};

                                        objs.id = sales1;

                                        objs.primary = true;

                                        objs.contribution = 50;


                                        salesreplist.push(objs);

                                    } else {
                                        log.debug('sales1', sales1);
                                        secondaryRep = sales1;
                                        const objs = {};
                                        objs.id = sales1;

                                        objs.primary = false;

                                        objs.contribution = 50;


                                        salesreplist.push(objs);
                                    }
                                }


                            } else {
                                secondaryRep = rec.getSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'employee',
                                    line: y
                                });

                                break;
                            }

                        }

                        rec.setValue('custbody_secondary_sales_rep', secondaryRep);
                    }




                    log.debug('salesreplist', salesreplist);

                    log.debug('Scount', Scount);

                    if (Scount == 1) {
                        let contribution = 100;
                        if (salesreplist && salesreplist.length == 1) {
                            contribution = 100;
                        } else if (salesreplist && salesreplist.length == 2) {
                            contribution = 50;
                        }
                        log.debug('contribution', contribution);

                        if (salesreplist && salesreplist.length > 0) {
                            for (let l = 0; l < salesreplist.length; l++) {




                                if (salesreplist[l].primary == true) {

                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'employee',
                                        line: l,
                                        value: salesreplist[l].id
                                    });

                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'contribution',
                                        line: l,
                                        value: contribution
                                    });

                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'isprimary',
                                        line: l,
                                        value: true
                                    });
                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'salesrole',
                                        line: l,
                                        value: -2
                                    });

                                } else {
                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'employee',
                                        line: l,
                                        value: salesreplist[l].id
                                    });
                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'contribution',
                                        line: l,
                                        value: contribution
                                    });

                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'salesrole',
                                        line: l,
                                        value: -2
                                    });
                                }

                            }
                        }


                    }




                } catch (er) {

                    log.error('ERROR', er.toString());
                }
            } else {
                if (rec.type == 'salesorder') {
                    try {
                        const sclass = rec.getValue('class');
                        const count = rec.getLineCount('item');

                        const entityId = rec.getValue('entity');


                        const custObj = record.load({
                            type: 'customer',
                            id: entityId
                        });



                        const sList = rec.getLineCount('salesteam');

                        log.debug('sList', sList);



                        const cSlist = custObj.getLineCount('salesteam');

                        log.debug('cSlist', cSlist);

                        if (cSlist && cSlist > 0 && sList == 0) {

                            for (let y = 0; y < cSlist; y++) {

                                const eId = custObj.getSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'employee',
                                    line: y
                                });

                                const isPrimary = custObj.getSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'isprimary',
                                    line: y
                                });

                                const contribution = custObj.getSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'contribution',
                                    line: y
                                });

                                const salesRole = custObj.getSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'salesrole',
                                    line: y
                                });

                                rec.setSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'employee',
                                    line: y,
                                    value: eId
                                });
                                rec.setSublistValue({
                                    sublistId: 'salesteam',
                                    fieldId: 'contribution',
                                    line: y,
                                    value: contribution
                                });

                                if (isPrimary == 'T' || isPrimary == true) {
                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'isprimary',
                                        line: y,
                                        value: true
                                    });
                                }

                                if (salesRole) {

                                    rec.setSublistValue({
                                        sublistId: 'salesteam',
                                        fieldId: 'salesrole',
                                        line: y,
                                        value: salesRole
                                    });
                                }


                            }
                        }


                        for (let x = 0; x < count; x++) {

                            const amountRev = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'amount',
                                line: x
                            });
                            rec.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'class',
                                value: sclass,
                                line: x
                            });

                            rec.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol_bill_amount',
                                value: amountRev,
                                line: x
                            });


                            const qty = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'quantity',
                                line: x
                            });


                            const costRate = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'rate',
                                line: x
                            });

                            let customCostRate = rec.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol2',
                                line: x
                            });

                            log.debug('customCostRate', customCostRate);

                            if (!customCostRate || customCostRate == 0.00000) {

                                log.debug('costRate', costRate);

                                customCostRate = costRate;
                                rec.setSublistValue({
                                    sublistId: 'item',
                                    fieldId: 'custcol2',
                                    value: costRate,
                                    line: x
                                });

                            }


                            rec.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol3',
                                value: parseFloat(customCostRate) * qty,
                                line: x
                            });

                        }



                    } catch (er) {

                        log.error('error', er.toString());

                        errorLogger.logError({
                            error: er,
                            title: 'update sales order script',
                            functionName: 'beforeSubmit',
                            recordType: scriptContext.newRecord.type,
                            recordId: scriptContext.newRecord.id,
                            details: { eventType: scriptContext.type }
                        });
                    }
                }

            }

        };

        /**
         * Function definition to be triggered after record is submitted.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {Record} scriptContext.oldRecord - Old record
         * @param {string} scriptContext.type - Trigger type
         * @Since 2015.2
         */
        const afterSubmit = (scriptContext) => {

            try {

                const recObj = scriptContext.newRecord;

				const recClass = recObj.getValue('class');

                let soId = recObj.getValue('custbody_linked_transaction');

                if (!soId && recObj.type == 'invoice') {
                    soId = recObj.getValue('createdfrom');
                }

                if (recObj.type == 'salesorder' && scriptContext.type == 'create') {

                    const thirdID = record.submitFields({
                        type: record.Type.SALES_ORDER,
                        id: recObj.id,
                        values: {
                            'custbody_linked_transaction': recObj.id,
                        }
                    });

                    log.debug('thirdID', thirdID);
                }

                if (recObj.type != 'invoice' && recObj.type != 'creditmemo') {
                    return;
                }

               if (recObj.type == 'invoice' && recClass == 2) {

                    const transactionSearchObj = search.create({
                        type: "transaction",
                        filters: [
                            ["mainline", "is", "F"],
                            "AND",
                            ["custbody_linked_transaction", "anyof", soId],
                            "AND",
                            ["type", "anyof", "VendBill", "CustCred", "CustInvc"],
                            "AND",
                            ["item.type", "noneof", "OthCharge"],
                            "AND",
                            ["taxline", "is", "F"]
                        ],
                        columns: [
                            search.createColumn({
                                name: "type",
                                summary: "GROUP",
                                label: "Type"
                            }),
                            search.createColumn({
                                name: "netamount",
                                summary: "SUM",
                                label: "Amount (Net)"
                            })
                        ]
                    });

                    const runSearch = transactionSearchObj.run().getRange(0, 100);

                    let invTotal = 0;

                    let billTotal = 0;
                    log.debug('runSearch', runSearch);
                    if (runSearch && runSearch.length > 0) {
                        for (let x = 0; x < runSearch.length; x++) {

                            const rType = runSearch[x].getText({
                                name: "type",
                                summary: "GROUP",
                                label: "Type"
                            });

                            log.debug('rType', rType);

                            let amt = runSearch[x].getValue({
                                name: "netamount",
                                summary: "SUM",
                                label: "Amount (Net)"
                            });

                            amt = Math.abs(amt);

                            log.debug('amt', amt);

                            if (rType == 'Invoice') {
                                invTotal = invTotal + Number(amt);
                            }

                            if (rType == 'Bill') {
                                billTotal = billTotal + Number(amt);
                            }


                        }
                        log.debug('invTotal', invTotal);
                        log.debug('billTotal', billTotal);

                        const diff = invTotal - billTotal;
                        log.debug('diff', diff);

                        // Submit a new value for a sales order's memo field.
                        const id = record.submitFields({
                            type: 'invoice',
                            id: recObj.id,
                            values: {
                                'custbody_dollar_diffrence': diff
                            }
                        });


                    }
                }

                if (recObj.type == 'creditmemo') {
                    const invoiceSearchObj = search.create({
                        type: "invoice",
                        filters: [
                            ["mainline", "is", "T"],
                            "AND",
                            ["custbody_linked_transaction", "anyof", soId],
                            "AND",
                            ["type", "anyof", "CustInvc"]
                        ],
                        columns: [
                            search.createColumn({
                                name: "custbody_total_cost",
                                label: "Total Cost"
                            }),
                            search.createColumn({
                                name: "custbody_estimated_profit",
                                label: "Estimated Profit"
                            }),
                            search.createColumn({
                                name: "custbody_dollar_diffrence",
                                label: "($) DIFFERENCE"
                            }),
                            search.createColumn({ name: "custbody_sales_rep_commission", label: "Sales Rep Commission" }),
                            search.createColumn({ name: "custbody_total_commission", label: "Total Commission" }),
                            search.createColumn({ name: "custbody_total_revenue", label: "Total Revenue " })
                        ]
                    });

                    const runSearch = invoiceSearchObj.run().getRange(0, 100);
                    log.debug('runSearch', runSearch);

                    if (runSearch && runSearch.length > 0) {

                        let invCost = runSearch[0].getValue('custbody_total_cost');

                        let invProfit = runSearch[0].getValue('custbody_estimated_profit');

                        let invDollar = runSearch[0].getValue('custbody_dollar_diffrence');

                        let tComm = runSearch[0].getValue('custbody_total_commission');

                        let sComm = runSearch[0].getValue('custbody_sales_rep_commission');

                        let tRev = runSearch[0].getValue('custbody_total_revenue');

                        if (tComm) {
                            tComm = Number(tComm) * -1;
                        }

                        if (sComm) {
                            sComm = Number(sComm) * -1;
                        }
                        if (invCost) {
                            invCost = Number(invCost) * -1;
                        }

                        if (invProfit) {
                            invProfit = Number(invProfit) * -1;
                        }

                        if (invDollar) {
                            invDollar = Number(invDollar) * -1;
                        }

                        if (tRev) {
                            tRev = Number(tRev) * -1;
                        }

                        const id = record.submitFields({
                            type: 'creditmemo',
                            id: recObj.id,
                            values: {
                                'custbody_total_cost': invCost,
                                'custbody_estimated_profit': invProfit,
                                'custbody_dollar_diffrence': invDollar,
                                'custbody_total_commission': tComm,
                                'custbody_sales_rep_commission': sComm,
                                'custbody_total_revenue': tRev
                            }
                        });
                    }

                }




            } catch (er) {
                log.error('ERROR', er.toString());

                errorLogger.logError({
                    error: er,
                    title: 'update sales order script',
                    functionName: 'afterSubmit',
                    recordType: scriptContext.newRecord.type,
                    recordId: scriptContext.newRecord.id,
                    details: { eventType: scriptContext.type }
                });

            }

        };


        const updateDeinedCost = (scriptContext, scriptObj) => {

            try {

                const rec = scriptContext.newRecord;

                const count = rec.getLineCount('item');

                const rClass = rec.getValue('class');

                if (rClass == scriptObj.getParameter({ name: 'custscript_update_so_class_national' })) {

                    getvendorBill(scriptContext);
                    return;
                }

                log.debug('count-so', count);

                const soId = rec.getValue('createdfrom');

                let costLines = '';

                if (soId) {

                    const itemfulfillmentSearchObj = search.create({
                        type: "itemfulfillment",
                        filters: [
                            ["type", "anyof", "ItemShip"],
                            "AND",
                            ["createdfrom", "anyof", soId],
                            "AND",
                            ["mainline", "is", "T"]
                        ],
                        columns: [
                            search.createColumn({
                                name: "custbody_cost_object",
                                label: "Cost Object"
                            })
                        ]
                    });

                    const runSearch = itemfulfillmentSearchObj.run().getRange(0, 100);
                    log.debug('runSearch', runSearch);
                    if (runSearch && runSearch.length > 0) {
                        costLines = runSearch[0].getValue('custbody_cost_object');
                    }



                }

                if (costLines) {

                    costLines = JSON.parse(costLines);
                    log.debug('costLines', costLines);
                }

                for (let s = 0; s < count; s++) {

                    const item = rec.getSublistValue({
                        sublistId: 'item',
                        fieldId: 'item',
                        line: s
                    });
                    const qty = rec.getSublistValue({
                        sublistId: 'item',
                        fieldId: 'quantity',
                        line: s
                    });

                    const sLine = rec.getSublistValue({
                        sublistId: 'item',
                        fieldId: 'orderline',
                        line: s
                    });
                    log.debug('item', item);

                    let aCost = parseFloat(getCost(item));
                    if (!aCost) {
                        aCost = 0;
                    }

                    if (costLines) {

                        if (costLines && costLines.length > 0) {

                            for (let i = 0; i < costLines.length; i++) {

                                const soLine = costLines[i].soline;

                                log.debug('soLine', soLine + '--' + sLine);

                                if (soLine == sLine) {
                                    aCost = costLines[i].cost;

                                    break;
                                }


                            }
                        }
                    }

                    log.debug('aCost', aCost);

                    let tCost = parseFloat(aCost) * parseFloat(qty);
                    aCost = Number(aCost).toFixed(5);
                    tCost = tCost.toFixed(5);
                    log.debug('aCost', aCost);
                    log.debug('tCost', tCost);
                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: 'custcol2',
                        value: aCost,
                        line: s
                    });
                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: 'custcol3',
                        value: tCost,
                        line: s
                    });



                }

                // Local class invoices: override inventory item lines with the weighted cost
                // of the lots (BOLs) the sale was actually filled from
                if ((rec.type == 'invoice' || rec.type == 'creditmemo') && rClass == scriptObj.getParameter({ name: 'custscript_update_so_class_local' })) {

                    updateLocalLotCost(rec);
                }

            } catch (er) {

                log.debug('ERROR-definedcost', er.toString());
            }
        };


        const getCost = (id) => {

            const itemSearchObj = search.create({
                type: "item",
                filters: [
                    ["internalid", "anyof", id]
                ],
                columns: [
                    search.createColumn({
                        name: "type",
                        label: "Type"
                    }),
                    search.createColumn({
                        name: "custitem_jaguar_item_categorization",
                        label: "Item Categorization"
                    }),
                    search.createColumn({
                        name: "costestimatetype",
                        label: "Cost Estimate Type"
                    }),
                    search.createColumn({
                        name: "costestimate",
                        label: "Item Defined Cost"
                    }),
                    search.createColumn({
                        name: "cost",
                        label: "Purchase Price"
                    }),
                    search.createColumn({
                        name: "averagecost",
                        label: "Average Cost"
                    }),
                    search.createColumn({
                        name: "lastpurchaseprice",
                        label: "Last Purchase Price"
                    })
                ]
            });


            const runSearch = itemSearchObj.run().getRange(0, 100);
            log.debug('runSearch', runSearch);

            if (runSearch && runSearch.length > 0) {

                const type = runSearch[0].getValue('type');

                const category = runSearch[0].getText('custitem_jaguar_item_categorization');

                const costType = runSearch[0].getValue('costestimatetype');

                const definedCost = runSearch[0].getValue('costestimate');

                const purchasePrice = runSearch[0].getValue('cost');

                const averageCost = runSearch[0].getValue('averagecost');

                const lastPurcahsePrice = runSearch[0].getValue('lastpurchaseprice');

                let actualcost = 0;
                let ind = -1;
                if (category) {
                    ind = category.indexOf('Fuel');
                    log.debug('ind', ind);
                }
                if (type == 'InvtPart' && costType == 'Purchase Price') {
                    actualcost = purchasePrice || lastPurcahsePrice;
                }
                if (type == 'InvtPart' && costType == 'Average Cost') {
                    actualcost = averageCost;
                }
                if (type == 'Service') {
                    actualcost = definedCost;
                }
                if (type == 'NonInvtPart' && costType == 'Item Defined Cost') {
                    actualcost = definedCost;
                }
                log.debug('actualcost', actualcost);
                return actualcost;
            }


        };


        const searchProject = (proId) => {

            const sArray = [];

            const jobSearchObj = search.create({
                type: "customer",
                filters: [
                    ["internalid", "anyof", proId],
                    "AND",
                    ["contribution", "greaterthan", "0"]
                ],
                columns: [
                    search.createColumn({
                        name: "salesteammember",
                        label: "Sales Team Member"
                    })
                ]
            });

            const runSearch = jobSearchObj.run().getRange(0, 100);
            log.debug('runSearch', runSearch);
            if (runSearch && runSearch.length > 0) {

                for (let i = 0; i < runSearch.length; i++) {
                    const customId = runSearch[i].getValue('salesteammember');

                    sArray.push(customId);
                }

                log.debug('sArray', sArray);
                return sArray;

            } else {
                return sArray;
            }




        };

        const getvendorBill = (scriptContext) => {

            const recObj = scriptContext.newRecord;

            const linkedId = recObj.getValue('custbody_linked_transaction');

            const vendorbillSearchObj = search.create({
                type: "vendorbill",
                filters: [
                    ["type", "anyof", "VendBill"],
                    "AND",
                    ["mainline", "is", "T"],
                    "AND",
                    ["custbody_linked_transaction", "anyof", linkedId]
                ],
                columns: [
                    search.createColumn({
                        name: "internalid",
                        label: "Internal ID"
                    })
                ]
            });
            const runSearch = vendorbillSearchObj.run().getRange(0, 100);
            log.debug('runSearch', runSearch);
            if (runSearch && runSearch.length > 0) {

                const billrec = runSearch[0].id;

                log.debug('billrec', billrec);

                const billRec = record.load({
                    type: record.Type.VENDOR_BILL,
                    id: billrec,
                    isDynamic: true
                });

                const lineCount = billRec.getLineCount({
                    sublistId: 'item'
                });

                // use 'expense' if updating expense lines

                const invLines = recObj.getLineCount({
                    sublistId: 'item'
                });

                for (let i = 0; i < lineCount; i++) {
                    const item = billRec.getSublistValue({
                        sublistId: 'item',
                        fieldId: 'item',
                        line: i
                    });

                    const aCost = billRec.getSublistValue({
                        sublistId: 'item',
                        fieldId: 'rate',
                        line: i
                    });

                    // loop invoice lines (was looping bill line count)
                    for (let j = 0; j < invLines; j++) {
                        const invitem = recObj.getSublistValue({
                            sublistId: 'item',
                            fieldId: 'item',
                            line: j
                        });

                        if (invitem == item) {


                            const qty = recObj.getSublistValue({
                                sublistId: 'item',
                                fieldId: 'quantity',
                                line: j
                            });


                            log.debug('aCost', aCost);

                            // keep aCost numeric so a second matching line doesn't call toFixed on a string
                            let tCost = parseFloat(aCost) * parseFloat(qty);
                            const aCostFixed = Number(aCost).toFixed(5);
                            tCost = tCost.toFixed(5);
                            log.debug('aCost', aCostFixed);
                            log.debug('tCost', tCost);
                            recObj.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol2',
                                value: aCostFixed,
                                line: j
                            });
                            recObj.setSublistValue({
                                sublistId: 'item',
                                fieldId: 'custcol3',
                                value: tCost,
                                line: j
                            });

                        }

                    }

                }


            }



        };

        /**
         * Local class invoice: weighted cost of the lots (BOLs) the sale was filled from.
         *
         *  1. Read the Item Fulfillment(s) of the Sales Order: inventory detail = lots + qty taken from each.
         *  2. Look up each lot's cost on customrecord_pmp_package (custrecord_bol = lot number, cost = custrecord_blucost).
         *  3. Unit cost = SUM(lot qty used x lot cost) / SUM(lot qty used)
         *       Scenario 1: (100x1.00 + 150x2.00) / 250                       = 1.60
         *       Scenario 2: (100x1.00 + 150x2.00 + 200x1.50 + 150x2.25) / 600 = 1.72917 (1.73)
         *     Only the quantity actually used from a lot counts.
         *  4. Set unit cost (custcol2) and total cost = unit x invoice qty (custcol3).
         *
         * Runs in beforeSubmit, so the profit / commission calculation that follows uses these costs.
         * Lines with no lot detail keep the cost already set by updateDeinedCost.
         */
        const updateLocalLotCost = (rec) => {

            try {

                const lineCount = rec.getLineCount({ sublistId: 'item' });

                // Lines that qualify: Inventory Item
                const targetLines = [];
                for (let i = 0; i < lineCount; i++) {
                    const itemType = rec.getSublistValue({ sublistId: 'item', fieldId: 'itemtype', line: i });
                    if (itemType !== INVENTORY_ITEM_TYPE) continue;
                    targetLines.push(i);
                }
                if (!targetLines.length) {
                    log.debug('Skipped', 'No Local inventory item lines');
                    return;
                }

                // Sales Order: Created From, falling back to the linked transaction field
                const soId = rec.getValue({ fieldId: LINKED_TXN_FIELD });
                if (!soId) {
                    log.debug('No sales order', `Invoice ${rec.id || '(new)'} has no Created From or ${LINKED_TXN_FIELD}`);
                    return;
                }

                // Step 1: lots + qty used per item
                const itemLots = getFulfilledLots(soId);
                const allLots = [...new Set(Object.values(itemLots).flatMap(lots => Object.keys(lots)))];
                if (!allLots.length) {
                    log.debug('No lot detail', `No fulfillment lots found for Sales Order ${soId}`);
                    return;
                }

                // Step 2: cost per lot
                const lotCost = getLotCosts(allLots);

                // Step 3: weighted unit cost per item
                const unitCostByItem = {};
                Object.keys(itemLots).forEach((itemId) => {
                    let totalQty = 0;
                    let totalCost = 0;
                    const breakdown = [];

                    Object.entries(itemLots[itemId]).forEach(([lot, qty]) => {
                        if (lotCost[lot] === undefined) {
                            log.audit('Missing lot cost', `No ${LOT_RECORD_TYPE} record with ${LOT_BOL_FIELD} "${lot}"`);
                            return;
                        }
                        totalQty += qty;
                        totalCost += qty * lotCost[lot];
                        breakdown.push(`${lot}: ${qty} x ${lotCost[lot]} = ${(qty * lotCost[lot]).toFixed(2)}`);
                    });

                    if (totalQty > 0) {
                        unitCostByItem[itemId] = totalCost / totalQty; // exact, rounded only when set
                        log.debug(`Item ${itemId} lot cost`,
                            `${breakdown.join(' | ')} || ${totalCost.toFixed(2)} / ${totalQty} = ${(totalCost / totalQty).toFixed(5)}`);
                    }
                });

                // Step 4: set custcol2 / custcol3
				log.debug('targetLines', targetLines);
                targetLines.forEach((i) => {
                    const itemId = rec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: i });
                    const unitCost = unitCostByItem[itemId];
					log.debug('unitCost', unitCost);
                    if (unitCost === undefined) return;

                    const qty = parseFloat(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i })) || 0;
                    const totalCost = unitCost * qty;
					
					

                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: UNIT_COST_FIELD,
                        line: i,
                        value: Number(unitCost).toFixed(5)
                    });
                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: TOTAL_COST_FIELD,
                        line: i,
                        value: totalCost.toFixed(5)
                    });
                });
            } catch (e) {
                // Don't block the invoice save if the lookup fails
                log.error('Lot cost update failed', e);
            }
        };

        /**
         * Inventory detail from every Item Fulfillment created from the Sales Order.
         * Returns { itemId: { lotName: qtyUsed } } — qty summed when a lot appears more than once.
         */
        const getFulfilledLots = (soId) => {
            const result = {};

            const results = search.create({
                type: search.Type.ITEM_FULFILLMENT,
                filters: [
                    ['createdfrom', 'anyof', soId], 'AND',
                   // ['mainline', 'is', 'F'], 'AND',
                    ['cogs', 'is', 'F'], 'AND',
                    ['shipping', 'is', 'F'], 'AND',
                    ['taxline', 'is', 'F'], 'AND',
                    ['inventorydetail.inventorynumber', 'noneof', '@NONE@']
                ],
                columns: [
                    'item',
                    search.createColumn({ name: 'inventorynumber', join: 'inventoryDetail' }),
                    search.createColumn({ name: 'quantity', join: 'inventoryDetail' })
                ]
            });

            const paged = results.runPaged({ pageSize: 1000 });
            paged.pageRanges.forEach((range) => {
                paged.fetch({ index: range.index }).data.forEach((r) => {
                    const itemId = r.getValue('item');
                    const lot = String(r.getText({ name: 'inventorynumber', join: 'inventoryDetail' }) || '').trim();
                    // fulfillment detail qty is negative (stock leaving) — use the absolute value
                    const qty = Math.abs(Number(r.getValue({ name: 'quantity', join: 'inventoryDetail' })) || 0);

                    if (!itemId || !lot || !qty) return;
                    if (!result[itemId]) result[itemId] = {};
                    result[itemId][lot] = (result[itemId][lot] || 0) + qty;
                });
            });
            return result;
        };

        /**
         * One search for all lots on customrecord_pmp_package, matching the lot number to custrecord_bol.
         * Returns { bol: cost }. If the same BOL is on more than one record, the first one found is used.
         */
        const getLotCosts = (lots) => {
            const bolFilters = [];
            lots.forEach((lot, i) => {
                if (i > 0) bolFilters.push('OR');
                bolFilters.push([LOT_BOL_FIELD, 'is', lot]);
            });

            const costs = {};
            search.create({
                type: LOT_RECORD_TYPE,
                filters: [['isinactive', 'is', 'F'], 'AND', bolFilters],
                columns: [LOT_BOL_FIELD, LOT_COST_FIELD]
            }).run().each((r) => {
                const bol = String(r.getValue(LOT_BOL_FIELD) || '').trim();
                const cost = parseFloat(r.getValue(LOT_COST_FIELD));
                if (bol && !isNaN(cost)) {
                    if (costs[bol] === undefined) {
                        costs[bol] = cost;
                    } else {
                        log.audit('Duplicate BOL', `More than one ${LOT_RECORD_TYPE} with ${LOT_BOL_FIELD} "${bol}"; using the first`);
                    }
                }
                return true;
            });
            return costs;
        };

        /**
         * Credit memo created from a Return Authorization:
         * copy unit cost (custcol2) from the matching RMA line and set
         * total cost (custcol3) = unit cost x credit memo qty.
         *
         * Lines are matched on the RMA line number (credit memo 'orderline' = RMA 'line');
         * if that is not available, the first RMA line with the same item is used.
         * If the RMA line has no unit cost but has a total cost, unit = total / RMA qty.
         * Credit memo lines with no RMA cost keep whatever cost was already set.
         */
        const updateCostFromRMA = (rec) => {

            try {

                const createdFrom = rec.getValue('createdfrom');
                if (!createdFrom) return;

                // Is "Created From" a Return Authorization?
                const srcLookup = search.lookupFields({
                    type: search.Type.TRANSACTION,
                    id: createdFrom,
                    columns: ['type']
                });
                const srcType = (srcLookup.type && srcLookup.type.length > 0) ? srcLookup.type[0].value : '';
                log.debug('createdfrom type', srcType);
                if (srcType !== 'RtnAuth') return;

                const rmaRec = record.load({
                    type: record.Type.RETURN_AUTHORIZATION,
                    id: createdFrom
                });

                // Collect RMA line costs
                const rmaByLine = {};
                const rmaByItem = {};
                const rmaCount = rmaRec.getLineCount({ sublistId: 'item' });

                for (let i = 0; i < rmaCount; i++) {
                    const lineNo = rmaRec.getSublistValue({ sublistId: 'item', fieldId: 'line', line: i });
                    const item = rmaRec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: i });
                    const rmaQty = parseFloat(rmaRec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i })) || 0;
                    let unitCost = parseFloat(rmaRec.getSublistValue({ sublistId: 'item', fieldId: 'rate', line: i }));
                    let totalCost = unitCost * rmaQty;

                    if ((isNaN(unitCost) || unitCost === 0) && !isNaN(totalCost) && rmaQty) {
                        unitCost = Math.abs(totalCost / rmaQty);
                    }
                    if (isNaN(unitCost)) continue;

                    const costObj = { unitCost: unitCost, totalCost: isNaN(totalCost) ? null : totalCost, qty: rmaQty };

                    if (lineNo) rmaByLine[String(lineNo)] = costObj;
                    if (item && rmaByItem[item] === undefined) rmaByItem[item] = costObj;
                }

                log.debug('RMA costs by line', rmaByLine);

                // Apply to the credit memo lines
                const cmCount = rec.getLineCount({ sublistId: 'item' });

                for (let j = 0; j < cmCount; j++) {
                    const orderLine = rec.getSublistValue({ sublistId: 'item', fieldId: 'orderline', line: j });
                    const item = rec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: j });

                    const rmaCost = (orderLine && rmaByLine[String(orderLine)]) || rmaByItem[item];
                    if (!rmaCost) continue;

                    const qty = parseFloat(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: j })) || 0;
                    const lineTotal = rmaCost.unitCost * qty;

                    log.debug('RMA cost applied', `CM line ${j} (RMA line ${orderLine}, item ${item}): ${rmaCost.unitCost} x ${qty} = ${lineTotal}`);

                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: UNIT_COST_FIELD,
                        line: j,
                        value: Number(rmaCost.unitCost).toFixed(5)
                    });
                    rec.setSublistValue({
                        sublistId: 'item',
                        fieldId: TOTAL_COST_FIELD,
                        line: j,
                        value: Number(lineTotal).toFixed(5)
                    });
                }

            } catch (e) {
                // Don't block the credit memo save if the RMA lookup fails
                log.error('RMA cost update failed', e.toString());
            }
        };

        return {
            // beforeLoad: beforeLoad,
            beforeSubmit: beforeSubmit,
            afterSubmit: afterSubmit
        };

    });