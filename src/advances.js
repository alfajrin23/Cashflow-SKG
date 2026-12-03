export function advancePaid(row, reimbursements, through = '9999-12-31') {
  return reimbursements.filter((payment) => payment.transaction_id === row.id && payment.payment_date <= through)
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
}

export function advanceOutstanding(transactions, reimbursements, through = '9999-12-31', accountId = null) {
  return transactions.filter((row) => row.is_advance && row.transaction_date <= through && (!accountId || row.account_id === accountId))
    .reduce((sum, row) => sum + Number(row.amount || 0) - advancePaid(row, reimbursements, through), 0);
}

export function cashTotals(rows, reimbursements = []) {
  const income = rows.filter((row) => row.kind === 'credit').reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const expense = rows.filter((row) => row.kind === 'debit' && !row.is_advance).reduce((sum, row) => sum + Number(row.amount || 0), 0)
    + reimbursements.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  return { income, expense, net: income - expense };
}
