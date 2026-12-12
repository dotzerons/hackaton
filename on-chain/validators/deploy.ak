use aiken/collection/list
use cardano/assets.{PolicyId}
use cardano/transaction.{Input, OutputReference, Transaction} as tx
//OutputReference exists only once, this prevents further mints
//by validating this, once token is issue it cant be minted or burned
//defined supply stays constant forever
validator token(utxo_ref: OutputReference) {
  mint(_rdmr: Data, _policy_id: PolicyId, tx: Transaction) {
    let Transaction { inputs, .. } = tx
        expect Some(_input) =
          list.find(inputs, fn(input) { input.output_reference == utxo_ref })
  True
  }
  else(_) {
    fail
  }
}
