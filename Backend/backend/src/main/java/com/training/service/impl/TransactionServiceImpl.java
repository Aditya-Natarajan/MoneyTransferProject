package com.training.service.impl;

import com.training.enums.TransactionStatus;
import com.training.enums.TransactionType;
import com.training.exceptions.AccountNotFoundException;
import com.training.exceptions.IncorrectPinException;
import com.training.exceptions.InsufficientBalanceException;
import com.training.dto.transaction.TransactionsDto;
import com.training.dto.transaction.TransferRequestDto;
import com.training.entities.Account;
import com.training.entities.Transaction;
import com.training.exceptions.SelfTransferException;
import com.training.repo.AccountRepo;
import com.training.repo.TransactionRepo;
import com.training.service.TransactionService;
import jakarta.transaction.Transactional;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;

@Service
public class TransactionServiceImpl implements TransactionService {

    private final TransactionRepo transactionRepo;
    private final AccountRepo accountRepo;

    public TransactionServiceImpl(TransactionRepo transactionRepo, AccountRepo accountRepo) {
        this.transactionRepo = transactionRepo;
        this.accountRepo = accountRepo;
    }

    @Override
    public Boolean transferMoney(TransferRequestDto transferRequestDto)
            throws AccountNotFoundException,IncorrectPinException,
            InsufficientBalanceException, SelfTransferException
    {
        if(Objects.equals(transferRequestDto.getSenderAccountNumber(), transferRequestDto.getReceiverAccountNumber())){
            transactionRepo.saveAndFlush(
                    new Transaction(null,
                            transferRequestDto.getSenderAccountNumber(),
                            transferRequestDto.getReceiverAccountNumber(),
                            transferRequestDto.getAmount(),
                            TransactionStatus.FAILED,
                            "can not transfer to same account",
                            null,LocalDateTime.now()));
            throw new SelfTransferException("Cant send to same account");
        }
        Optional<Account> sender = accountRepo.findById(transferRequestDto.getSenderAccountNumber());
        Optional<Account> reciever = accountRepo.findById(transferRequestDto.getReceiverAccountNumber());
        // check Exceptions
        if(sender.isEmpty() || reciever.isEmpty()){
            transactionRepo.saveAndFlush(
                    new Transaction(null,
                            transferRequestDto.getSenderAccountNumber(),
                            transferRequestDto.getReceiverAccountNumber(),
                            transferRequestDto.getAmount(),
                            TransactionStatus.FAILED,
                            "Unidentified sender and reciever",
                            null,LocalDateTime.now()));
            throw new AccountNotFoundException();
        }
        Account senderAccount = sender.get();
        Account receiverAccount = reciever.get();
        if(senderAccount.getAccountBalance() < transferRequestDto.getAmount()){
            transactionRepo.saveAndFlush(
                    new Transaction(null,
                            transferRequestDto.getSenderAccountNumber(),
                            transferRequestDto.getReceiverAccountNumber(),
                            transferRequestDto.getAmount(),
                            TransactionStatus.FAILED,
                            "insufficient balance",
                            null,LocalDateTime.now()));
            throw new InsufficientBalanceException();
        }
        if(!Objects.equals(senderAccount.getUser().getPassword(), transferRequestDto.getSenderAccountPin())){
            transactionRepo.saveAndFlush(
                    new Transaction(null,
                            transferRequestDto.getSenderAccountNumber(),
                            transferRequestDto.getReceiverAccountNumber(),
                            transferRequestDto.getAmount(),
                            TransactionStatus.FAILED,
                            "incorrect pin",
                            null,LocalDateTime.now()));
            throw new IncorrectPinException();
        }


        // debit amount
        Double amount = transferRequestDto.getAmount();
        senderAccount.debit(amount);
        // credit amount
        receiverAccount.credit(amount);
        // commit
        accountRepo.save(senderAccount);
        accountRepo.save(receiverAccount);
        // add to transaction table
        Transaction transaction = new Transaction
                (null,senderAccount.getAccountId(), receiverAccount.getAccountId()
                        ,amount, TransactionStatus.SUCCESS,""
                        ,transferRequestDto.getIdempotencyKey(), LocalDateTime.now());
        transactionRepo.save(transaction);
        return true;
    }

    @Override
    public List<TransactionsDto> getTransactions(Long accountNumber) throws AccountNotFoundException {
        List<Transaction> txns = transactionRepo.findAllByFromAccountOrToAccount(accountNumber, accountNumber);
        
        // Collect all unique account IDs involved to fetch names in one go
        java.util.Set<Long> otherAccountIds = new java.util.HashSet<>();
        for (Transaction txn : txns) {
            otherAccountIds.add(Objects.equals(txn.getFromAccount(), accountNumber) ? txn.getToAccount() : txn.getFromAccount());
        }

        // Fetch all names in a single batch
        List<Account> otherAccounts = accountRepo.findAllById(otherAccountIds);
        java.util.Map<Long, String> nameMap = new java.util.HashMap<>();
        for (Account acc : otherAccounts) {
            nameMap.put(acc.getAccountId(), acc.getAccountHolderName());
        }

        List<TransactionsDto> transactions = new ArrayList<>();
        for (Transaction txn : txns) {
            TransactionsDto tdto = new TransactionsDto();
            Long otherNumber = Objects.equals(txn.getFromAccount(), accountNumber) ? txn.getToAccount() : txn.getFromAccount();
            String type = Objects.equals(txn.getFromAccount(), accountNumber) ? TransactionType.DEBIT.toString() : TransactionType.CREDIT.toString();

            tdto.setOtherAccountName(nameMap.getOrDefault(otherNumber, "Unknown Account"));
            tdto.setTransactionId(txn.getTransactionId());
            tdto.setTransactionStatus(txn.getTransactionStatus());
            tdto.setAmount(txn.getAmount());
            tdto.setType(type);
            transactions.add(tdto);
        }
        return transactions;
    }
}
