use aiken/collection/dict
use aiken/collection/list
use aiken/builtin
use cardano/address.{Address, VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction} as tx

fn setariff(n: Int) -> Int {
  if n == 1 {
    1000
  } else if n == 2 {
    100
  } else if n == 3 {
    20
  } else {
    10
  }
}
fn revi(tok: ByteArray, i: Int, l: Int) -> Bool {
        if l==i {
          True
        } else {
		let ch = builtin.index_bytearray(tok, i)
                if (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch == 45 {
                  revi(tok,i+1,l)
                } else {
                False
                }
        }
}

validator registertld(tld: ByteArray) {
//fee wallet and tld defined in mesh
 mint(_rdmr: Data, policy_id: PolicyId, tx: Transaction) {
let adminwallet=#"1824d62504f3e9823667b3fc995442ef309c4e23bc05dbd444501949"
let feewallet=#"21133e28f9f9db50ab91126fc4163c79152851a041f021952c53da35"
let utility_id = #"03c99508b65505f6b3fb61cafe9f7002e6708192b7380f377ab803a7"
let utilityname="DZ"
 let charstld=builtin.length_of_bytearray(tld) // lenght of tld ".d0.to" = 6
 let Transaction { mint, outputs, .. } = tx // grab inputs, mint and outputs only
// now grab minted asset ammount and name
 expect [Pair(asset_name, amount)] =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
// now we check name is a valid domain name
 let longi=builtin.length_of_bytearray(asset_name) // total lenght
 let domainlong=longi-charstld //lenght of domain only
 let hayguiones=!(builtin.index_bytearray(asset_name, 0)==45 || builtin.index_bytearray(asset_name, domainlong-1)==45) // cant start or end with -
 let is_valid = revi(asset_name,0,domainlong) // a-z 0-9 and - only
//find payment
 expect Some(payment) =
  list.find(outputs,fn(output){output.address.payment_credential==VerificationKey(feewallet)})
 expect [Pair(utility, paid)] =
      payment.value
        |> assets.tokens(utility_id)
        |> dict.to_pairs()
//return validation bool
// only 1 NFT + valid domain lenght + valid TLD + no start/end- + payment ok
list.has(tx.extra_signatories, adminwallet) && //domain must be aproved by cross-chain checker to ensure its unused
amount == 1  && is_valid && (domainlong > 0 && domainlong <= 63) && builtin.slice_bytearray(domainlong, longi, asset_name) == tld && hayguiones && paid==setariff(domainlong) && utility==utilityname

  }  else(_) {
    fail
  }
}
