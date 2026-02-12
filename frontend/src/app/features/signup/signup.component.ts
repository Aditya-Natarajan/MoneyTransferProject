import { Component, OnDestroy } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService } from '../../services/auth.service';
import { AccountService } from '../../services/account.service';
import { BehaviorSubject, Subject, forkJoin, of } from 'rxjs';
import { catchError, finalize, map, switchMap, takeUntil } from 'rxjs/operators';
import { ApiAccountSuccessCreation, ApiUserSuccessLoginOrSignUpDto } from '../../core/api/backend-contracts';
import { mapLoginSuccessToSessionUser } from '../../core/api/api-mappers';
import { SessionUser } from '../../core/models/session-user.model';

type AccountType = 'SAVINGS' | 'CURRENT';

@Component({
  selector: 'app-signup',
  standalone: false,
  templateUrl: './signup.component.html',
  styleUrls: ['./signup.component.css']
})
export class SignupComponent implements OnDestroy {
  signupForm: FormGroup;
  hidePassword = true;
  isLoading$ = new BehaviorSubject<boolean>(false);

  accountTypes: Array<{ value: AccountType; label: string; icon: string; description: string }> = [
    {
      value: 'SAVINGS',
      label: 'Savings Account',
      icon: 'savings',
      description: 'For daily transactions and savings'
    },
    {
      value: 'CURRENT',
      label: 'Current Account',
      icon: 'account_balance_wallet',
      description: 'For business and frequent transactions'
    }
  ];

  selectedAccountTypes: AccountType[] = [];
  showAccountSelection = false;
  signupResponse: ApiUserSuccessLoginOrSignUpDto | null = null;

  private destroyed$ = new Subject<void>();

  constructor(
    private fb: FormBuilder,
    private router: Router,
    private snackBar: MatSnackBar,
    private authService: AuthService,
    private accountService: AccountService
  ) {
    this.signupForm = this.fb.group({
      firstName: ['', Validators.required],
      lastName: ['', Validators.required],
      username: ['', Validators.required],
      email: ['', [Validators.required, Validators.email]],
      phoneNumber: ['', [Validators.required, Validators.pattern(/^[0-9]{10}$/)]],
      password: ['', [Validators.required, Validators.minLength(6)]]
    });
  }

  toggleAccountType(type: AccountType): void {
    if (this.selectedAccountTypes.includes(type)) {
      this.selectedAccountTypes = [];
    } else {
      this.selectedAccountTypes = [type];
    }
  }

  isAccountTypeSelected(type: AccountType): boolean {
    return this.selectedAccountTypes.includes(type);
  }

  canSelectMore(): boolean {
    return this.selectedAccountTypes.length < 1;
  }

  getAccountTypeCount(type: AccountType): number {
    return this.selectedAccountTypes.filter((t) => t === type).length;
  }

  onSubmit(): void {
    if (this.signupForm.valid && this.selectedAccountTypes.length > 0) {
      this.isLoading$.next(true);

      const signupData = {
        phoneNumber: this.signupForm.get('phoneNumber')?.value,
        email: this.signupForm.get('email')?.value,
        username: this.signupForm.get('username')?.value,
        password: this.signupForm.get('password')?.value,
        firstName: this.signupForm.get('firstName')?.value,
        lastName: this.signupForm.get('lastName')?.value
      };

      this.authService
        .signup(signupData)
        .pipe(
          switchMap((res) => {
            if (!res || !res.token || !res.id) {
              throw new Error('Invalid signup response');
            }

            this.signupResponse = res;

            const accountCreationRequests = this.selectedAccountTypes.map((accountType) =>
              this.accountService
                .createAccount({
                  accountHolderName: `${signupData.firstName} ${signupData.lastName}`,
                  accountType,
                  userId: res.id
                })
                .pipe(
                  catchError((err) => {
                    console.error(`Failed to create ${accountType} account:`, err);
                    return of(null);
                  })
                )
            );

            if (accountCreationRequests.length === 0) {
              return of(res);
            }

            return forkJoin(accountCreationRequests).pipe(
              map((creationResponses) => this.mergeCreatedAccounts(res, creationResponses))
            );
          }),
          finalize(() => this.isLoading$.next(false)),
          takeUntil(this.destroyed$)
        )
        .subscribe({
          next: (res) => {
            if (!res || !res.token) {
              this.snackBar.open('Signup succeeded but received invalid response. Please try logging in.', 'Close', {
                duration: 4000,
                panelClass: ['error-snackbar']
              });
              this.router.navigate(['/login']);
              return;
            }

            this.signupResponse = res;

            if ((res.accountNumbers?.length || 0) > 1) {
              this.showAccountSelection = true;
              this.snackBar.open('Account created successfully! Select an account to continue.', 'Close', {
                duration: 3000,
                panelClass: ['success-snackbar']
              });
              return;
            }

            this.finishSignup(res, signupData.username, res.accountNumbers?.[0]);
          },
          error: (err) => {
            console.error('Signup API error:', err);
            try {
              if (err && err.status === 400 && err.error && typeof err.error === 'string') {
                const msg = err.error as string;
                if (msg.toLowerCase().includes('already')) {
                  const control = this.signupForm.get('username');
                  if (control) control.setErrors({ serverError: msg });
                } else {
                  this.snackBar.open('Signup Failed: ' + msg, 'Close', { duration: 3000, panelClass: ['error-snackbar'] });
                }
                return;
              }

              if (err && err.status === 400 && err.error && typeof err.error === 'object') {
                const payload = err.error;

                if (payload.fieldErrors && Array.isArray(payload.fieldErrors)) {
                  payload.fieldErrors.forEach((fe: any) => {
                    const control = this.signupForm.get(fe.field);
                    if (control) {
                      control.setErrors({ serverError: fe.message });
                    }
                  });
                  return;
                }

                if (payload.errors && typeof payload.errors === 'object') {
                  Object.keys(payload.errors).forEach((field) => {
                    const control = this.signupForm.get(field);
                    if (control) control.setErrors({ serverError: payload.errors[field] });
                  });
                  return;
                }

                if (payload.message) {
                  this.snackBar.open('Signup Failed: ' + payload.message, 'Close', {
                    duration: 3000,
                    panelClass: ['error-snackbar']
                  });
                  return;
                }
              }
            } catch {
              // fall through to generic message
            }

            const generic =
              err && err.error && err.error.message
                ? err.error.message
                : err && err.message
                  ? err.message
                  : 'Please try again';
            this.snackBar.open('Signup Failed: ' + generic, 'Close', {
              duration: 3000,
              panelClass: ['error-snackbar']
            });
          }
        });
    } else if (this.selectedAccountTypes.length === 0) {
      this.snackBar.open('Please select at least one account type', 'Close', {
        duration: 3000,
        panelClass: ['error-snackbar']
      });
    }
  }

  proceedWithAccount(accountNumber: number, _balance: number): void {
    if (!this.signupResponse) {
      console.error('No signup response available');
      return;
    }

    const holderName = this.signupForm.get('username')?.value || 'User';
    this.finishSignup(this.signupResponse, holderName, accountNumber);
  }

  getAccountLabel(index: number): string {
    if (!this.signupResponse) return '';
    const account = this.signupResponse.accountNumbers[index];
    return `Account ${account}`;
  }

  getFormattedBalance(index: number): string {
    if (!this.signupResponse) return '₹0.00';
    const balance = this.signupResponse.accountBalance[index] ?? 0;
    return `₹${balance.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  private finishSignup(res: ApiUserSuccessLoginOrSignUpDto, holderName: string, accountNumber?: number): void {
    const session: SessionUser =
      accountNumber != null
        ? {
            token: res.token,
            holderName,
            accountId: String(accountNumber)
          }
        : mapLoginSuccessToSessionUser(res, holderName);

    this.authService.setSession(session);
    localStorage.setItem('id', String(res.id));
    sessionStorage.setItem('id', String(res.id));

    this.snackBar.open('Account created successfully! Logging in...', 'Close', {
      duration: 3000,
      panelClass: ['success-snackbar']
    });

    this.router.navigate(['/dashboard']);
  }

  private mergeCreatedAccounts(
    signupRes: ApiUserSuccessLoginOrSignUpDto,
    creationResponses: Array<ApiAccountSuccessCreation | null>
  ): ApiUserSuccessLoginOrSignUpDto {
    const mergedNumbers = [...(signupRes.accountNumbers || [])];
    const mergedBalances = [...(signupRes.accountBalance || [])];

    creationResponses.forEach((response) => {
      if (!response || !response.accountNumbers || response.accountNumbers.length === 0) {
        return;
      }

      response.accountNumbers.forEach((accountNumber, index) => {
        if (!mergedNumbers.includes(accountNumber)) {
          mergedNumbers.push(accountNumber);
          mergedBalances.push(response.accountBalance?.[index] ?? 0);
        }
      });
    });

    return {
      ...signupRes,
      accountNumbers: mergedNumbers,
      accountBalance: mergedBalances
    };
  }

  ngOnDestroy(): void {
    this.destroyed$.next();
    this.destroyed$.complete();
    this.isLoading$.complete();
  }
}
