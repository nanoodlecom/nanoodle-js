;; gather and scatter copy a picture into the rows that a convolution multiplies, and add them back. gemm multiplies:
;; C += A * B for float32 matrices, the one heavy operation in training a small network (src/trainnet/trainer.mjs).
;; A and B have a step between rows and one between columns, in bytes, so either can be read transposed. C is stored by rows.
;; Both are first copied into narrow strips: four rows of A and eight columns of B that the kernel reads in order.
;; MADD(x, y, sum) becomes one fused instruction where the browser has it. scripts/trainnet/build-wasm.mjs writes both forms.
(module
  (import "m" "memory" (memory 1))
  ;; to[i] = from[map[i]]
  (func (export "gather") (param $to i32) (param $from i32) (param $map i32) (param $count i32)
    (loop $next
      (f32.store (local.get $to) (f32.load (i32.add (local.get $from) (i32.load (local.get $map)))))
      (local.set $to (i32.add (local.get $to) (i32.const 4))) (local.set $map (i32.add (local.get $map) (i32.const 4)))
      (br_if $next (local.tee $count (i32.sub (local.get $count) (i32.const 1))))))
  ;; to[map[i]] += from[i]
  (func (export "scatter") (param $to i32) (param $from i32) (param $map i32) (param $count i32) (local $at i32)
    (loop $next
      (local.set $at (i32.add (local.get $to) (i32.load (local.get $map))))
      (f32.store (local.get $at) (f32.add (f32.load (local.get $at)) (f32.load (local.get $from))))
      (local.set $from (i32.add (local.get $from) (i32.const 4))) (local.set $map (i32.add (local.get $map) (i32.const 4)))
      (br_if $next (local.tee $count (i32.sub (local.get $count) (i32.const 1))))))
  ;; to[i] = a from[map[0]] + b from[map[1]] + c from[map[2]] + d from[map[3]], with four places in the map for each number
  (func (export "blend") (param $to i32) (param $from i32) (param $map i32) (param $count i32) (param $a f32) (param $b f32) (param $c f32) (param $d f32)
    (loop $next
      (f32.store (local.get $to) (f32.add
        (f32.add (f32.mul (local.get $a) (f32.load (i32.add (local.get $from) (i32.load (local.get $map))))) (f32.mul (local.get $b) (f32.load (i32.add (local.get $from) (i32.load offset=4 (local.get $map))))))
        (f32.add (f32.mul (local.get $c) (f32.load (i32.add (local.get $from) (i32.load offset=8 (local.get $map))))) (f32.mul (local.get $d) (f32.load (i32.add (local.get $from) (i32.load offset=12 (local.get $map))))))))
      (local.set $to (i32.add (local.get $to) (i32.const 4))) (local.set $map (i32.add (local.get $map) (i32.const 16)))
      (br_if $next (local.tee $count (i32.sub (local.get $count) (i32.const 1))))))
  ;; The way back: to[map[j]] += weight[j] from[i]
  (func (export "spread") (param $to i32) (param $from i32) (param $map i32) (param $count i32) (param $a f32) (param $b f32) (param $c f32) (param $d f32) (local $at i32) (local $v f32)
    (loop $next
      (local.set $v (f32.load (local.get $from)))
      (local.set $at (i32.add (local.get $to) (i32.load (local.get $map)))) (f32.store (local.get $at) (f32.add (f32.load (local.get $at)) (f32.mul (local.get $a) (local.get $v))))
      (local.set $at (i32.add (local.get $to) (i32.load offset=4 (local.get $map)))) (f32.store (local.get $at) (f32.add (f32.load (local.get $at)) (f32.mul (local.get $b) (local.get $v))))
      (local.set $at (i32.add (local.get $to) (i32.load offset=8 (local.get $map)))) (f32.store (local.get $at) (f32.add (f32.load (local.get $at)) (f32.mul (local.get $c) (local.get $v))))
      (local.set $at (i32.add (local.get $to) (i32.load offset=12 (local.get $map)))) (f32.store (local.get $at) (f32.add (f32.load (local.get $at)) (f32.mul (local.get $d) (local.get $v))))
      (local.set $from (i32.add (local.get $from) (i32.const 4))) (local.set $map (i32.add (local.get $map) (i32.const 16)))
      (br_if $next (local.tee $count (i32.sub (local.get $count) (i32.const 1))))))
  ;; Four rows by eight columns of the product, into 128 bytes at $t.
  (func $kernel (param $k i32) (param $a i32) (param $b i32) (param $t i32)
    (local $p v128) (local $q v128) (local $x v128)
    (local $c0 v128) (local $c1 v128) (local $c2 v128) (local $c3 v128) (local $c4 v128) (local $c5 v128) (local $c6 v128) (local $c7 v128)
    (loop $next
      (local.set $p (v128.load (local.get $b)))
      (local.set $q (v128.load offset=16 (local.get $b)))
      (local.set $x (v128.load32_splat (local.get $a)))
      (local.set $c0 (MADD (local.get $x) (local.get $p) (local.get $c0)))
      (local.set $c1 (MADD (local.get $x) (local.get $q) (local.get $c1)))
      (local.set $x (v128.load32_splat offset=4 (local.get $a)))
      (local.set $c2 (MADD (local.get $x) (local.get $p) (local.get $c2)))
      (local.set $c3 (MADD (local.get $x) (local.get $q) (local.get $c3)))
      (local.set $x (v128.load32_splat offset=8 (local.get $a)))
      (local.set $c4 (MADD (local.get $x) (local.get $p) (local.get $c4)))
      (local.set $c5 (MADD (local.get $x) (local.get $q) (local.get $c5)))
      (local.set $x (v128.load32_splat offset=12 (local.get $a)))
      (local.set $c6 (MADD (local.get $x) (local.get $p) (local.get $c6)))
      (local.set $c7 (MADD (local.get $x) (local.get $q) (local.get $c7)))
      (local.set $a (i32.add (local.get $a) (i32.const 16)))
      (local.set $b (i32.add (local.get $b) (i32.const 32)))
      (br_if $next (local.tee $k (i32.sub (local.get $k) (i32.const 1)))))
    (v128.store (local.get $t) (local.get $c0)) (v128.store offset=16 (local.get $t) (local.get $c1))
    (v128.store offset=32 (local.get $t) (local.get $c2)) (v128.store offset=48 (local.get $t) (local.get $c3))
    (v128.store offset=64 (local.get $t) (local.get $c4)) (v128.store offset=80 (local.get $t) (local.get $c5))
    (v128.store offset=96 (local.get $t) (local.get $c6)) (v128.store offset=112 (local.get $t) (local.get $c7)))
  ;; Copy $count lines of $k numbers into strips of $wide lines (4 or 8), side by side. Missing lines at the end are zero.
  ;; Whole strips go four numbers at a time, when either the lines or the numbers along them lie next to each other.
  (func $pack (param $count i32) (param $k i32) (param $wide i32) (param $from i32) (param $line i32) (param $step i32) (param $to i32)
    (local $i i32) (local $j i32) (local $w i32) (local $src i32) (local $row i32) (local $out i32) (local $bytes i32)
    (local $r0 v128) (local $r1 v128) (local $r2 v128) (local $r3 v128) (local $t0 v128) (local $t1 v128) (local $t2 v128) (local $t3 v128)
    (local.set $bytes (i32.shl (local.get $wide) (i32.const 2)))
    (loop $strips
      (local.set $j (i32.const 0)) (local.set $row (local.get $from))
      (block $done
        (if (i32.le_s (i32.add (local.get $i) (local.get $wide)) (local.get $count))
          (then
            (if (i32.eq (local.get $line) (i32.const 4))
              (then
                (loop $copy
                  (v128.store (local.get $to) (v128.load (local.get $row)))
                  (if (i32.eq (local.get $wide) (i32.const 8)) (then (v128.store offset=16 (local.get $to) (v128.load offset=16 (local.get $row)))))
                  (local.set $to (i32.add (local.get $to) (local.get $bytes)))
                  (local.set $row (i32.add (local.get $row) (local.get $step)))
                  (br_if $copy (i32.lt_s (local.tee $j (i32.add (local.get $j) (i32.const 1))) (local.get $k))))
                (br $done)))
            (if (i32.eq (local.get $step) (i32.const 4))
              (then
                (block $short
                  (loop $turn
                    (br_if $short (i32.gt_s (i32.add (local.get $j) (i32.const 4)) (local.get $k)))
                    (local.set $w (i32.const 0)) (local.set $src (local.get $row)) (local.set $out (local.get $to))
                    (loop $half
                      (local.set $r0 (v128.load (local.get $src))) (local.set $src (i32.add (local.get $src) (local.get $line)))
                      (local.set $r1 (v128.load (local.get $src))) (local.set $src (i32.add (local.get $src) (local.get $line)))
                      (local.set $r2 (v128.load (local.get $src))) (local.set $src (i32.add (local.get $src) (local.get $line)))
                      (local.set $r3 (v128.load (local.get $src))) (local.set $src (i32.add (local.get $src) (local.get $line)))
                      (local.set $t0 (i8x16.shuffle 0 1 2 3 16 17 18 19 4 5 6 7 20 21 22 23 (local.get $r0) (local.get $r1)))
                      (local.set $t1 (i8x16.shuffle 0 1 2 3 16 17 18 19 4 5 6 7 20 21 22 23 (local.get $r2) (local.get $r3)))
                      (local.set $t2 (i8x16.shuffle 8 9 10 11 24 25 26 27 12 13 14 15 28 29 30 31 (local.get $r0) (local.get $r1)))
                      (local.set $t3 (i8x16.shuffle 8 9 10 11 24 25 26 27 12 13 14 15 28 29 30 31 (local.get $r2) (local.get $r3)))
                      (v128.store (local.get $out) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t0) (local.get $t1)))
                      (v128.store (i32.add (local.get $out) (local.get $bytes)) (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t0) (local.get $t1)))
                      (v128.store (i32.add (local.get $out) (i32.shl (local.get $bytes) (i32.const 1))) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $t2) (local.get $t3)))
                      (v128.store (i32.add (local.get $out) (i32.mul (local.get $bytes) (i32.const 3))) (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $t2) (local.get $t3)))
                      (local.set $out (i32.add (local.get $out) (i32.const 16)))
                      (br_if $half (i32.lt_s (local.tee $w (i32.add (local.get $w) (i32.const 4))) (local.get $wide))))
                    (local.set $to (i32.add (local.get $to) (i32.shl (local.get $bytes) (i32.const 2))))
                    (local.set $row (i32.add (local.get $row) (i32.const 16)))
                    (local.set $j (i32.add (local.get $j) (i32.const 4)))
                    (br $turn)))))))
        (br_if $done (i32.ge_s (local.get $j) (local.get $k)))
        (loop $along
          (local.set $w (i32.const 0)) (local.set $src (local.get $row))
          (loop $across
            (f32.store (local.get $to)
              (if (result f32) (i32.lt_s (i32.add (local.get $i) (local.get $w)) (local.get $count))
                (then (f32.load (local.get $src))) (else (f32.const 0))))
            (local.set $src (i32.add (local.get $src) (local.get $line)))
            (local.set $to (i32.add (local.get $to) (i32.const 4)))
            (br_if $across (i32.lt_s (local.tee $w (i32.add (local.get $w) (i32.const 1))) (local.get $wide))))
          (local.set $row (i32.add (local.get $row) (local.get $step)))
          (br_if $along (i32.lt_s (local.tee $j (i32.add (local.get $j) (i32.const 1))) (local.get $k)))))
      (local.set $from (i32.add (local.get $from) (i32.mul (local.get $line) (local.get $wide))))
      (br_if $strips (i32.lt_s (local.tee $i (i32.add (local.get $i) (local.get $wide))) (local.get $count)))))
  ;; $work needs room for 128 bytes, A rounded up to four rows and B rounded up to eight columns.
  (func (export "gemm") (param $m i32) (param $n i32) (param $k i32)
    (param $a i32) (param $arow i32) (param $acol i32) (param $b i32) (param $brow i32) (param $bcol i32) (param $c i32) (param $crow i32) (param $work i32)
    (local $i i32) (local $j i32) (local $pa i32) (local $pb i32) (local $at i32) (local $r i32) (local $s i32) (local $to i32) (local $rows i32) (local $cols i32) (local $astrip i32) (local $bstrip i32) (local $ap i32)
    (local.set $pa (i32.add (local.get $work) (i32.const 128)))
    (local.set $astrip (i32.shl (local.get $k) (i32.const 4)))
    (local.set $bstrip (i32.shl (local.get $k) (i32.const 5)))
    (local.set $pb (i32.add (local.get $pa) (i32.mul (local.get $astrip) (i32.shr_u (i32.add (local.get $m) (i32.const 3)) (i32.const 2)))))
    (call $pack (local.get $m) (local.get $k) (i32.const 4) (local.get $a) (local.get $arow) (local.get $acol) (local.get $pa))
    (call $pack (local.get $n) (local.get $k) (i32.const 8) (local.get $b) (local.get $bcol) (local.get $brow) (local.get $pb))
    (loop $columns
      (local.set $cols (i32.sub (local.get $n) (local.get $j)))
      (if (i32.gt_s (local.get $cols) (i32.const 8)) (then (local.set $cols (i32.const 8))))
      (local.set $i (i32.const 0)) (local.set $ap (local.get $pa))
      (loop $lines
        (local.set $rows (i32.sub (local.get $m) (local.get $i)))
        (if (i32.gt_s (local.get $rows) (i32.const 4)) (then (local.set $rows (i32.const 4))))
        (call $kernel (local.get $k) (local.get $ap) (local.get $pb) (local.get $work))
        (local.set $r (i32.const 0))
        (loop $add
          (local.set $to (i32.add (i32.add (local.get $c) (i32.mul (i32.add (local.get $i) (local.get $r)) (local.get $crow))) (i32.shl (local.get $j) (i32.const 2))))
          (local.set $at (i32.add (local.get $work) (i32.shl (local.get $r) (i32.const 5))))
          (if (i32.eq (local.get $cols) (i32.const 8))
            (then
              (v128.store (local.get $to) (f32x4.add (v128.load (local.get $to)) (v128.load (local.get $at))))
              (v128.store offset=16 (local.get $to) (f32x4.add (v128.load offset=16 (local.get $to)) (v128.load offset=16 (local.get $at)))))
            (else
              (local.set $s (i32.const 0))
              (loop $one
                (f32.store (local.get $to) (f32.add (f32.load (local.get $to)) (f32.load (local.get $at))))
                (local.set $to (i32.add (local.get $to) (i32.const 4))) (local.set $at (i32.add (local.get $at) (i32.const 4)))
                (br_if $one (i32.lt_s (local.tee $s (i32.add (local.get $s) (i32.const 1))) (local.get $cols))))))
          (br_if $add (i32.lt_s (local.tee $r (i32.add (local.get $r) (i32.const 1))) (local.get $rows))))
        (local.set $ap (i32.add (local.get $ap) (local.get $astrip)))
        (br_if $lines (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 4))) (local.get $m))))
      (local.set $pb (i32.add (local.get $pb) (local.get $bstrip)))
      (br_if $columns (i32.lt_s (local.tee $j (i32.add (local.get $j) (i32.const 8))) (local.get $n)))))
)
