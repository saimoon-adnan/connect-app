-- Allow post photos up to 20 MB in the shared media bucket.
update storage.buckets
set file_size_limit = 20971520
where id = 'profile-media';
