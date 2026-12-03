# Cashflow SKG

Web app pencatatan arus kas PT Swatama Karya Gemilang. Aplikasi berdiri sendiri dan memakai Supabase untuk autentikasi serta penyimpanan data.

## Dana talangan dan reimbursement

Setelah migrasi rekening dan kategori, jalankan `supabase/migrations/20261203_cashflow_advances.sql` melalui Supabase SQL Editor sebelum menggunakan versi aplikasi ini. Migrasi ini menambahkan penanda dana talangan dan riwayat reimbursement; transaksi lama tetap memakai sumber uang perusahaan.

Pada transaksi uang keluar, pilih **Dana talangan pribadi** sebagai sumber pembayaran. Simulasi menunjukkan biaya kategori dan sisa talangan sebelum penyimpanan. Biaya tetap masuk kategori asli pada tanggal transaksi; saldo buku kas baru berkurang saat reimbursement dicatat. Ringkasan dana talangan menunjukkan sisa sampai akhir bulan yang dipilih, termasuk talangan dari bulan sebelumnya. Riwayat reimbursement mendukung pembayaran sebagian dan penghapusan catatan yang keliru. Reimbursement menggunakan buku kas transaksi asal dan tidak menambah biaya kategori. Untuk menghapus transaksi yang sudah memiliki reimbursement, hapus catatan reimbursement terlebih dahulu.

Ekspor CSV dan Excel mencantumkan sumber pembayaran, biaya kategori, dan reimbursement secara terpisah. Kolom uang keluar dan arus bersih mencerminkan pembayaran dari perusahaan; biaya yang ditalangi tercantum di kolom biaya kategori.

Untuk melunasi beberapa talangan sekaligus, pilih transaksi di bagian **Riwayat dan reimbursement**, lalu tekan **Konfirmasi reimbursement**. Periksa daftar, total sisa, dan tanggal pembayaran sebelum konfirmasi. Semua pilihan diproses dalam satu operasi; jika sisa salah satu transaksi berubah, seluruh konfirmasi dibatalkan agar dapat diperiksa ulang. Jalankan juga `supabase/migrations/20261204_cashflow_batch_reimbursements.sql` di Supabase SQL Editor setelah migrasi dana talangan sebelumnya.
