/**
 *@NApiVersion 2.x
 *@NScriptType UserEventScript
 */
define(['N/record', 'N/search', './errorLogger'], function (record, search, errorLogger) {

   function beforeLoad(context) {
    
    try{
      var type = context.type;

      var newRec =  context.newRecord;

      var type = newRec.type;

      log.debug('type', type);

      if(type == 'employee'){
        var expenseSublist = context.form.getSublist({‌id:'payroll'});
      log.debug('expenseSublist', expenseSublist);
		expenseSublist.setDisplayType = 'hidden';
      }

	//if (expenseForm == 103) {‌ //change this to an internal id of the custom form you want to hide the expense subtab.
		
	//}
    }catch(er){
      log.error('ERROR', er.toString());
    }
	
}
 

    function beforeSubmit(context) {
        try {

         var newRec =  context.newRecord
			
			if(context.type == 'edit'){
				
				
				
				var oldRec = context.oldRecord;
              var type = newRec.type;
				 if(type == 'employee'){return;}
				
				var commissionNew = newRec.getValue('custentity_commission_percent');
				
				var commissionOld = oldRec.getValue('custentity_commission_percent');
				
				var creditLimitNew = newRec.getValue('creditlimit');
				
				var creditLimitOld = oldRec.getValue('creditlimit');
				
				if(commissionNew && commissionNew != commissionOld){
					newRec.setValue('custentity_update_child_customer', true);
				}
				
				if(creditLimitNew && creditLimitNew != creditLimitOld){
										newRec.setValue('custentity_update_child_customer', true);
				}
				
				
			}
          if(context.type == 'edit' && newRec.type != 'employee'){
              // Flag children for update when the parent's VAT Reg Number changes
              var vatRegNew = newRec.getValue('vatregnumber') || '';
              var vatRegOld = context.oldRecord.getValue('vatregnumber') || '';
              if(vatRegNew != vatRegOld){
                  newRec.setValue('custentity_update_child_customer', true);
              }
          }

          // Child customer: inherit VAT Reg Number from parent customer
          if((context.type == 'create' || context.type == 'edit') && newRec.type == 'customer'){
              var parentId = newRec.getValue('parent');
              if(parentId && parentId != newRec.id){
                  var parentFields = search.lookupFields({
                      type: search.Type.CUSTOMER,
                      id: parentId,
                      columns: ['vatregnumber']
                  });
                  var parentVatReg = parentFields.vatregnumber || '';
                  log.debug('Parent VAT Reg Number', { parentId: parentId, vatregnumber: parentVatReg });
                  newRec.setValue('vatregnumber', parentVatReg);
              }
          }

          var isParent = newRec.getValue('hasparent');

          log.debug('isParent', isParent);
          if(isParent == 'F'|| isParent == false){
              newRec.setValue('custentity_tax_id', newRec.getValue('vatregnumber'));
          }
         
						
            log.debug({
                title: "context",
                details: context
            });

            var recObj = context.newRecord;
            log.debug({
                title: 'recObj',
                details: recObj
            });

            // Get the current value of the 'salesrep' field
            var getvalue = recObj.getValue({
                fieldId: 'salesrep'
            });

            log.debug({
                title: "getvalue",
                details: getvalue
            });

            // Set the 'salesrep' field to an empty string
            recObj.setValue({
                fieldId: 'salesrep',
                value: ""
            });

            log.debug({
                title: "setValue",
                details: "Salesrep field set to an empty string"
            });
        } catch (e) {
            log.error({
                title: "Error in beforeSubmit",
                details: e
            });
			
			errorLogger.logError({
                error: e,
                title: 'Update SalesRep',
                functionName: 'afterSubmit',
                recordType: context.newRecord.type,
                recordId: context.newRecord.id,
                details: { eventType: context.type }
            });
        }
    }

    return {
      beforeLoad:beforeLoad,
        beforeSubmit: beforeSubmit
    };
});